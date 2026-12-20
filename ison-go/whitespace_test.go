package ison

import (
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// writer pairs every serializer with the reader for its format.
type writer struct {
	label string
	write func(*Document) (string, error)
	read  func(string) (*Document, error)
}

func writers() []writer {
	return []writer{
		{"Dumps", Dumps, Parse},
		{"Dumps aligned", func(d *Document) (string, error) {
			return DumpsWithOptions(d, DumpsOptions{AlignColumns: true, Delimiter: " "})
		}, Parse},
		{"DumpsCanonical", DumpsCanonical, Parse},
		{"DumpsISONL", DumpsISONL, ParseISONL},
		{"DumpsCanonicalISONL", DumpsCanonicalISONL, ParseISONL},
	}
}

func stringDoc(name string, fields []string, rows []Row) *Document {
	block := NewBlock("table", name)
	for _, f := range fields {
		block.AddField(f, "")
	}
	for _, r := range rows {
		block.AddRow(r)
	}
	doc := NewDocument()
	doc.AddBlock(block)
	return doc
}

// Every reader trims each line with Unicode-aware trimming, so a value holding
// whitespace other than space and tab lost it at a line edge when written
// bare: "a\u3000" as the last cell read back as "a", and "\u00a0" alone read
// back as a blank line that ended the block.
func TestUnicodeWhitespaceValuesRoundTrip(t *testing.T) {
	values := []string{
		"a\u00a0", "\u3000", "x\u2028y", "\u000b", "\u0085z", "\u000c", "\u2029",
		"\u1680", "\ufeff", "\u001c", "a\u202f", "\u205fb",
	}
	for _, v := range values {
		layouts := []struct {
			fields []string
			row    Row
		}{
			{[]string{"v", "w"}, Row{"v": String(v), "w": String("x")}},
			{[]string{"w", "v"}, Row{"w": String("x"), "v": String(v)}},
			{[]string{"v"}, Row{"v": String(v)}},
		}
		for _, l := range layouts {
			doc := stringDoc("t", l.fields, []Row{l.row})
			for _, w := range writers() {
				out, err := w.write(doc)
				require.NoError(t, err, w.label)
				back, err := w.read(out)
				require.NoError(t, err, "%s: %q", w.label, out)
				require.Len(t, back.Order, 1, "%s: %q", w.label, out)
				block := back.Blocks[back.Order[0]]
				require.Len(t, block.Rows, 1, "%s: %q in %v -> %q", w.label, v, l.fields, out)
				assert.Equal(t, l.row, block.Rows[0], "%s: %q in %v -> %q", w.label, v, l.fields, out)
			}
		}
	}
}

// A one-column row holding "---" was written bare and read back as the summary
// separator, moving every later row into the summary.
func TestSummarySeparatorLookalikeRoundTrip(t *testing.T) {
	cells := []string{"a", "---", "b", "----", "---x"}
	rows := []Row{}
	for _, c := range cells {
		rows = append(rows, Row{"v": String(c)})
	}
	doc := stringDoc("t", []string{"v"}, rows)
	want := append([]string{}, cells...)
	sort.Strings(want)
	for _, w := range writers() {
		out, err := w.write(doc)
		require.NoError(t, err, w.label)
		back, err := w.read(out)
		require.NoError(t, err, w.label)
		block := back.Blocks[back.Order[0]]
		got := []string{}
		for _, r := range block.Rows {
			got = append(got, r["v"].StringVal)
		}
		sort.Strings(got)
		assert.Equal(t, want, got, "%s: %q", w.label, out)
		assert.Empty(t, block.SummaryRow, "%s: %q", w.label, out)
	}
}

// A header is trimmed like a row, so a field named "t\u3000" written last read
// back as "t".
func TestUnicodeWhitespaceNamesRejected(t *testing.T) {
	docs := map[string]*Document{
		"field U+3000":        stringDoc("t", []string{"t\u3000"}, []Row{{"t\u3000": Int(1)}}),
		"field U+00A0 inside": stringDoc("t", []string{"a\u00a0b"}, []Row{{"a\u00a0b": Int(1)}}),
		"block name U+00A0":   stringDoc("t\u00a0", []string{"id"}, []Row{{"id": Int(1)}}),
	}
	for label, doc := range docs {
		for _, w := range writers() {
			_, err := w.write(doc)
			assert.Error(t, err, "%s accepted %s", w.label, label)
		}
	}
}

func refDoc(ref Reference) *Document {
	// The reference sits in the last column, where a reader's line trim would
	// reach it.
	return stringDoc("t", []string{"id", "ref"}, []Row{{"id": Int(1), "ref": Ref(ref)}})
}

// A reference is written bare, so whitespace at its end is trimmed away when it
// lands last on the line: :a\u3000 read back as :a. Every part's edges are
// refused, for one simple rule; whitespace inside a part stays legal.
func TestReferenceEdgeWhitespaceRejected(t *testing.T) {
	refs := []Reference{
		{ID: "a\u3000"},
		{ID: "\u00a0a"},
		{ID: "a", Namespace: "p\u00a0"},
		{ID: "a", Namespace: "\u2028p"},
		{ID: "a", Relationship: "OWNS\u00a0"},
		{ID: "a\ufeff"},
	}
	for _, ref := range refs {
		for _, w := range writers() {
			_, err := w.write(refDoc(ref))
			if assert.Error(t, err, "%s accepted %#v", w.label, ref) {
				assert.True(t, strings.HasPrefix(err.Error(), "reference "), "%s: %v", w.label, err)
			}
		}
	}
}

func TestReferenceInternalWhitespaceRoundTrips(t *testing.T) {
	refs := []Reference{{ID: "a\u00a0b"}, {ID: "x", Namespace: "p\u3000q"}}
	for _, ref := range refs {
		for _, w := range writers() {
			out, err := w.write(refDoc(ref))
			require.NoError(t, err, w.label)
			back, err := w.read(out)
			require.NoError(t, err, w.label)
			got, ok := back.Blocks[back.Order[0]].Rows[0]["ref"].AsRef()
			require.True(t, ok, "%s: %q", w.label, out)
			assert.Equal(t, ref, got, "%s: %q", w.label, out)
		}
	}
}
