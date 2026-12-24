package ison

import (
	"math"
	"math/big"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// --- custom block kinds ----------------------------------------------------

func TestCustomKindParsesAndRoundTrips(t *testing.T) {
	src := "nodes.p\nid name\n1 Alice\n\nmy-kind_2.x\na\n1\n"
	doc, err := Parse(src)
	require.NoError(t, err)
	require.Len(t, doc.Order, 2)

	b, ok := doc.Get("p")
	require.True(t, ok)
	assert.Equal(t, "nodes", b.Kind)
	assert.Len(t, b.Rows, 1)

	b2, ok := doc.Get("x")
	require.True(t, ok)
	assert.Equal(t, "my-kind_2", b2.Kind)

	out, err := Dumps(doc)
	require.NoError(t, err)
	assert.Contains(t, out, "nodes.p\n")
	assert.Contains(t, out, "my-kind_2.x\n")
}

func TestCustomKindLoneTokenStartsNewBlockInsideBlock(t *testing.T) {
	// No blank line: a lone header-shaped token ends the block, any kind.
	doc, err := Parse("table.a\nid\n1\nnodes.p\nid\n2\n")
	require.NoError(t, err)
	require.Len(t, doc.Order, 2)
	a, _ := doc.Get("a")
	assert.Len(t, a.Rows, 1)
}

func TestHeaderShapedTokenWithOtherTokensIsARow(t *testing.T) {
	// Only a LONE token is a header; with company it is row data.
	doc, err := Parse("table.a\nx y\nnodes.p 2\n")
	require.NoError(t, err)
	require.Len(t, doc.Order, 1)
	a, _ := doc.Get("a")
	require.Len(t, a.Rows, 1)
	assert.Equal(t, "nodes.p", a.Rows[0]["x"].StringVal)
}

func TestHeaderLookalikeValueStaysQuoted(t *testing.T) {
	b := NewBlock("table", "t")
	b.AddField("v", "")
	b.AddRow(Row{"v": String("nodes.p")})
	doc := NewDocument()
	doc.AddBlock(b)
	out, err := Dumps(doc)
	require.NoError(t, err)
	assert.Contains(t, out, `"nodes.p"`)
	back, err := Parse(out)
	require.NoError(t, err)
	got, _ := back.Get("t")
	require.Len(t, got.Rows, 1)
	assert.Equal(t, "nodes.p", got.Rows[0]["v"].StringVal)
}

// --- floats are plain decimal ----------------------------------------------

func TestFloatPlainDecimal(t *testing.T) {
	cases := map[float64]string{
		1e21:                "1000000000000000000000.0",
		8.95e-14:            "0.0000000000000895",
		-2.5e-6:             "-0.0000025",
		1.5:                 "1.5",
		100:                 "100.0",
		1e-7:                "0.0000001",
		0.30000000000000004: "0.30000000000000004",
	}
	for f, want := range cases {
		assert.Equal(t, want, formatFloat(f))
	}
	assert.Equal(t, "-0.0", formatFloat(negZero()))
	assert.NotContains(t, formatFloat(5e-324), "e")
	assert.NotContains(t, formatFloat(1.7976931348623157e308), "e")
}

func negZero() float64 {
	return math.Copysign(0, -1)
}

func TestExponentTokenIsStringNotFloat(t *testing.T) {
	for _, tok := range []string{"1e21", "1E5", "1e-7", ".5", "1.", "+1", "inf", "nan", "Infinity", "0x1F", "1_000", "0x1p-2"} {
		v := parseValue(tok, "")
		assert.Equal(t, TypeString, v.Type, tok)
		assert.Equal(t, tok, v.StringVal, tok)
	}
	assert.Equal(t, TypeFloat, parseValue("1.5", "").Type)
	assert.Equal(t, TypeFloat, parseValue("-0.0", "").Type)
	assert.Equal(t, TypeInt, parseValue("-0", "").Type)
}

// --- integers beyond int64 -------------------------------------------------

func TestBigIntegerReadExact(t *testing.T) {
	cases := map[string]string{
		"1234567890123456789012345":    "1234567890123456789012345",
		"-9223372036854775809":         "-9223372036854775809",
		"9223372036854775808":          "9223372036854775808",
		"000123456789012345678901234":  "123456789012345678901234",
		"-000000000000000000000000000": "",
	}
	for tok, want := range cases {
		v := parseValue(tok, "")
		if want == "" {
			assert.Equal(t, TypeInt, v.Type, tok)
			continue
		}
		assert.Equal(t, TypeBigInt, v.Type, tok)
		assert.Equal(t, want, v.ToISON(), tok)
	}
	// Inside int64 stays Int.
	assert.Equal(t, TypeInt, parseValue("9223372036854775807", "").Type)
	assert.Equal(t, TypeInt, parseValue("-9223372036854775808", "").Type)
	assert.Equal(t, TypeInt, parseValue("00000000000000000000000012", "").Type)
	assert.Equal(t, int64(12), parseValue("00000000000000000000000012", "").IntVal)
}

func TestBigIntegerTypedHint(t *testing.T) {
	v := parseValue("1234567890123456789012345", "int")
	assert.Equal(t, TypeBigInt, v.Type)
}

func TestBigIntegerAccessorsAndJSON(t *testing.T) {
	v := parseValue("-1234567890123456789012345", "")
	n, ok := v.AsBigInt()
	require.True(t, ok)
	want, _ := new(big.Int).SetString("-1234567890123456789012345", 10)
	assert.Equal(t, 0, n.Cmp(want))
	_, ok = v.AsInt()
	assert.False(t, ok)
	f, ok := v.AsFloat()
	assert.True(t, ok)
	assert.InDelta(t, -1.234567890123456789e24, f, 1e10)

	small, ok := Int(5).AsBigInt()
	require.True(t, ok)
	assert.Equal(t, int64(5), small.Int64())

	doc, err := Parse("table.t\nid\n1234567890123456789012345\n")
	require.NoError(t, err)
	js, err := doc.ToJSON()
	require.NoError(t, err)
	assert.Contains(t, js, "1234567890123456789012345")
	assert.NotContains(t, js, `"1234567890123456789012345"`)
	assert.NotContains(t, js, "e+")
}

func TestBigIntegerRoundTripsAllSerializers(t *testing.T) {
	doc, err := Parse("table.t\nid n\n000123456789012345678901234 -9223372036854775809\n")
	require.NoError(t, err)
	for name, f := range map[string]func(*Document) (string, error){
		"dumps": Dumps, "canonical": DumpsCanonical, "isonl": DumpsISONL, "canonical_isonl": DumpsCanonicalISONL,
	} {
		out, err := f(doc)
		require.NoError(t, err, name)
		assert.Contains(t, out, "123456789012345678901234", name)
		assert.NotContains(t, out, "000123", name)
		assert.Contains(t, out, "-9223372036854775809", name)
		assert.NotContains(t, out, `"-9223372036854775809"`, name)
	}
}

func TestBigIntegerReferenceStaysExact(t *testing.T) {
	v := parseValue(":1234567890123456789012345", "")
	require.Equal(t, TypeReference, v.Type)
	assert.Equal(t, "1234567890123456789012345", v.RefVal.ID)
	assert.Equal(t, ":1234567890123456789012345", v.ToISON())
}

func TestBigIntegerCanonicalSortIsOrdinalString(t *testing.T) {
	doc, err := Parse("table.t\nid\n9223372036854775808\n12\n1234567890123456789012345\n")
	require.NoError(t, err)
	out, err := DumpsCanonical(doc)
	require.NoError(t, err)
	assert.Equal(t, "table.t\nid\n12\n1234567890123456789012345\n9223372036854775808", out)
}

// --- number lookalike quoting ----------------------------------------------

func TestLooksLikeNumber(t *testing.T) {
	yes := []string{"1", "-1", "+1", "1.", ".5", "1.5", "1e5", "1E5", "1e-7", "-1.5e+3", "8.95E-14",
		"1_000", "1_0.0_1e1_0", "nan", "NaN", "NAN", "inf", "-inf", "+Inf", "Infinity", "-INFINITY",
		"٣٤", "𝟏𝟐", "1٣", "007", "-0"}
	no := []string{"", "0x1F", "1e", "+-1", "1__0", "_1", "1_", "e5", ".", "-", "+", "infinit", "nanx",
		"1٫5", "²", "½", "1._5", "1_.5", "1e_5", "1 ", "0x1p-2", "1e5.5", "--1", "plain", "1,5"}
	for _, s := range yes {
		assert.True(t, looksLikeNumber(s), "%q should look like a number", s)
	}
	for _, s := range no {
		assert.False(t, looksLikeNumber(s), "%q should not look like a number", s)
	}
}

func TestNumberLookalikeQuotingBothSerializers(t *testing.T) {
	for _, s := range []string{"1e5", "+1", "1.", ".5", "1_000", "8.95E-14", "NaN", "-inf", "٣٤", "𝟏𝟐"} {
		assert.True(t, strings.HasPrefix(quoteISONIfNeeded(s), `"`), s)
		assert.True(t, strings.HasPrefix(quoteISONLIfNeeded(s), `"`), s)
	}
	for _, s := range []string{"0x1F", "1e", "+-1", "1__0", "_1", "1_", "²", "½", "1٫5", "infinit"} {
		assert.Equal(t, s, quoteISONIfNeeded(s))
		assert.Equal(t, s, quoteISONLIfNeeded(s))
	}
}

// --- float type hint --------------------------------------------------------

func TestFloatHintDoesNotWidenTheNumberGrammar(t *testing.T) {
	// A `:float` hint may not make a token a float that the plain reader
	// leaves a string. Every other port reads these as strings.
	for _, tok := range []string{"1e5", "1E5", "+1.5", ".5", "5.", "nan", "inf", "Infinity", "0x1p-2", "1_0"} {
		doc, err := Parse("table.t\nid x:float\n1 " + tok + "\n")
		require.NoError(t, err, tok)
		b, _ := doc.Get("t")
		v := b.Rows[0]["x"]
		assert.Equal(t, TypeString, v.Type, "token %q under :float", tok)
	}

	// Integers and plain decimals still become floats under the hint.
	doc, err := Parse("table.t\nid x:float\n1 5\n2 -2.50\n")
	require.NoError(t, err)
	b, _ := doc.Get("t")
	assert.Equal(t, TypeFloat, b.Rows[0]["x"].Type)
	assert.Equal(t, TypeFloat, b.Rows[1]["x"].Type)
}
