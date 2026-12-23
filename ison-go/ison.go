// Package ison provides a parser and serializer for the ISON (Interchange Simple Object Notation) format.
// ISON is a minimal, token-efficient data format optimized for LLMs and Agentic AI workflows.
package ison

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/big"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Version is the current version of the ison-go package
const Version = "1.3.0"

// ValueType represents the type of an ISON value
type ValueType int

const (
	TypeNull ValueType = iota
	TypeBool
	TypeInt
	TypeFloat
	TypeString
	TypeReference
	// TypeBigInt is an integer outside the int64 range, held exactly as its
	// normalized decimal digits (BigIntVal). Integers inside int64 stay TypeInt.
	TypeBigInt
)

// Reference represents an ISON reference (e.g., :1, :user:42, :OWNS:5)
type Reference struct {
	ID           string
	Namespace    string
	Relationship string
}

// ToISON converts the reference back to ISON format
func (r Reference) ToISON() string {
	if r.Relationship != "" {
		return fmt.Sprintf(":%s:%s", r.Relationship, r.ID)
	}
	if r.Namespace != "" {
		return fmt.Sprintf(":%s:%s", r.Namespace, r.ID)
	}
	return fmt.Sprintf(":%s", r.ID)
}

// IsRelationship returns true if this is a relationship reference (uppercase namespace)
func (r Reference) IsRelationship() bool {
	return r.Relationship != ""
}

// GetNamespace returns the namespace or relationship name
func (r Reference) GetNamespace() string {
	if r.Relationship != "" {
		return r.Relationship
	}
	return r.Namespace
}

// String returns the string representation of the reference
func (r Reference) String() string {
	return r.ToISON()
}

// MarshalJSON implements json.Marshaler for Reference
func (r Reference) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]interface{}{
		"_ref":         r.ID,
		"_namespace":   r.Namespace,
		"_relationship": r.Relationship,
	})
}

// Value represents an ISON value which can be null, bool, int, float, string, or reference
type Value struct {
	Type      ValueType
	BoolVal   bool
	IntVal    int64
	BigIntVal string // normalized decimal digits when Type == TypeBigInt
	FloatVal  float64
	StringVal string
	RefVal    Reference
}

// Null creates a null Value
func Null() Value {
	return Value{Type: TypeNull}
}

// Bool creates a boolean Value
func Bool(v bool) Value {
	return Value{Type: TypeBool, BoolVal: v}
}

// Int creates an integer Value
func Int(v int64) Value {
	return Value{Type: TypeInt, IntVal: v}
}

// BigInt creates an integer Value from decimal digits of any size. The digits
// are normalized (leading zeros stripped, "-0" becomes "0"). A value that fits
// in int64 becomes an ordinary Int. It returns Null for text that is not an
// integer.
func BigInt(digits string) Value {
	if !integerPattern.MatchString(digits) {
		return Null()
	}
	if n, err := strconv.ParseInt(digits, 10, 64); err == nil {
		return Int(n)
	}
	neg := strings.HasPrefix(digits, "-")
	digits = strings.TrimPrefix(digits, "-")
	digits = strings.TrimLeft(digits, "0")
	if neg {
		digits = "-" + digits
	}
	return Value{Type: TypeBigInt, BigIntVal: digits}
}

// Float creates a float Value
func Float(v float64) Value {
	return Value{Type: TypeFloat, FloatVal: v}
}

// String creates a string Value
func String(v string) Value {
	return Value{Type: TypeString, StringVal: v}
}

// Ref creates a reference Value
func Ref(r Reference) Value {
	return Value{Type: TypeReference, RefVal: r}
}

// IsNull returns true if the value is null
func (v Value) IsNull() bool {
	return v.Type == TypeNull
}

// AsBool returns the boolean value
func (v Value) AsBool() (bool, bool) {
	if v.Type == TypeBool {
		return v.BoolVal, true
	}
	return false, false
}

// AsInt returns the integer value
func (v Value) AsInt() (int64, bool) {
	if v.Type == TypeInt {
		return v.IntVal, true
	}
	return 0, false
}

// AsBigInt returns the integer value exactly, for Int and BigInt alike
func (v Value) AsBigInt() (*big.Int, bool) {
	switch v.Type {
	case TypeInt:
		return big.NewInt(v.IntVal), true
	case TypeBigInt:
		n, ok := new(big.Int).SetString(v.BigIntVal, 10)
		return n, ok
	}
	return nil, false
}

// AsFloat returns the float value
func (v Value) AsFloat() (float64, bool) {
	if v.Type == TypeFloat {
		return v.FloatVal, true
	}
	if v.Type == TypeInt {
		return float64(v.IntVal), true
	}
	if v.Type == TypeBigInt {
		f, _ := strconv.ParseFloat(v.BigIntVal, 64)
		return f, true
	}
	return 0, false
}

// AsString returns the string value
func (v Value) AsString() (string, bool) {
	if v.Type == TypeString {
		return v.StringVal, true
	}
	return "", false
}

// AsRef returns the reference value
func (v Value) AsRef() (Reference, bool) {
	if v.Type == TypeReference {
		return v.RefVal, true
	}
	return Reference{}, false
}

// Interface returns the Go interface{} representation of the value
func (v Value) Interface() interface{} {
	switch v.Type {
	case TypeNull:
		return nil
	case TypeBool:
		return v.BoolVal
	case TypeInt:
		return v.IntVal
	case TypeFloat:
		return v.FloatVal
	case TypeBigInt:
		n, _ := v.AsBigInt()
		return n
	case TypeString:
		return v.StringVal
	case TypeReference:
		return v.RefVal
	default:
		return nil
	}
}

// ToISON converts the value to its ISON string representation.
//
// Null is emitted as "null", not the "~" alias. Both are accepted on input,
// but ison-py and ison-js parse a bare "~" as the string "~", so emitting it
// silently turned every null into a string when the document crossed
// implementations. "null" is read as null everywhere.
func (v Value) ToISON() string {
	switch v.Type {
	case TypeNull:
		return "null"
	case TypeBool:
		if v.BoolVal {
			return "true"
		}
		return "false"
	case TypeInt:
		return strconv.FormatInt(v.IntVal, 10)
	case TypeBigInt:
		return v.BigIntVal
	case TypeFloat:
		return formatFloat(v.FloatVal)
	case TypeString:
		return quoteISONIfNeeded(v.StringVal)
	case TypeReference:
		return v.RefVal.ToISON()
	default:
		return "null"
	}
}

// MarshalJSON implements json.Marshaler for Value
func (v Value) MarshalJSON() ([]byte, error) {
	return json.Marshal(v.Interface())
}

// formatNumber renders a float in ISON's canonical numeric form.
//
// ISON has one integer-valued number: a float that happens to be integral
// renders as an integer, which strconv.FormatFloat with precision -1 already
// does. The format defines it that way because JavaScript cannot do otherwise --
// there 1.0 and 1 are the same value.
//
// Negative zero is the exception, and the only one. It is integral but has no
// integer form, and FormatFloat renders it "-0", which is read back as the
// integer 0 and loses the sign. "-0.0" keeps it, and keeps these bytes
// identical to the other six implementations.
func formatFloat(f float64) string {
	if f == 0 && math.Signbit(f) {
		return "-0.0"
	}
	s := strconv.FormatFloat(f, 'f', -1, 64)
	// A float renders as a float. FormatFloat drops the ".0" from an integral
	// value, so 1.0 came out as "1" and was read back as the integer 1 --
	// corrupting the value in transport, silently, between two systems that
	// both believed they were speaking ISON.
	if !strings.ContainsAny(s, ".eE") {
		s += ".0"
	}
	return s
}

// FieldInfo represents information about a field/column in an ISON block
type FieldInfo struct {
	Name     string
	TypeHint string // "int", "float", "bool", "string", "ref", "computed", or ""
}

// Row represents a single row in an ISON block
type Row map[string]Value

// Block represents an ISON block (table or object)
type Block struct {
	Kind       string      // "table", "object", or "meta"
	Name       string      // Block name (e.g., "users", "config")
	Fields     []FieldInfo // Field definitions in order
	Rows       []Row       // Data rows
	SummaryRow Row         // Summary row after ---
}

// NewBlock creates a new Block with the given kind and name
func NewBlock(kind, name string) *Block {
	return &Block{
		Kind:   kind,
		Name:   name,
		Fields: []FieldInfo{},
		Rows:   []Row{},
	}
}

// AddField adds a field to the block
func (b *Block) AddField(name, typeHint string) {
	b.Fields = append(b.Fields, FieldInfo{Name: name, TypeHint: typeHint})
}

// AddRow adds a row to the block
func (b *Block) AddRow(row Row) {
	b.Rows = append(b.Rows, row)
}

// GetFieldNames returns the field names in order
func (b *Block) GetFieldNames() []string {
	names := make([]string, len(b.Fields))
	for i, f := range b.Fields {
		names[i] = f.Name
	}
	return names
}

// ToDict converts the block to a map representation
func (b *Block) ToDict() map[string]interface{} {
	result := map[string]interface{}{
		"kind": b.Kind,
		"name": b.Name,
	}

	// Fields with type hints
	fields := make([]map[string]interface{}, len(b.Fields))
	for i, f := range b.Fields {
		fields[i] = map[string]interface{}{
			"name":     f.Name,
			"typeHint": f.TypeHint,
		}
	}
	result["fields"] = fields

	// Rows as list of maps
	rows := make([]map[string]interface{}, len(b.Rows))
	for i, row := range b.Rows {
		rowMap := make(map[string]interface{})
		for k, v := range row {
			rowMap[k] = v.Interface()
		}
		rows[i] = rowMap
	}
	result["rows"] = rows

	if b.SummaryRow != nil {
		summary := make(map[string]interface{})
		for k, v := range b.SummaryRow {
			summary[k] = v.Interface()
		}
		result["summary"] = summary
	}

	return result
}

// Document represents a parsed ISON document containing multiple blocks
type Document struct {
	Blocks map[string]*Block
	Order  []string // Block names in order of appearance
}

// NewDocument creates a new empty Document
func NewDocument() *Document {
	return &Document{
		Blocks: make(map[string]*Block),
		Order:  []string{},
	}
}

// AddBlock adds a block to the document
func (d *Document) AddBlock(block *Block) {
	if _, exists := d.Blocks[block.Name]; !exists {
		d.Order = append(d.Order, block.Name)
	}
	d.Blocks[block.Name] = block
}

// Get returns a block by name
func (d *Document) Get(name string) (*Block, bool) {
	block, ok := d.Blocks[name]
	return block, ok
}

// ToDict converts the document to a map representation
func (d *Document) ToDict() map[string]interface{} {
	result := make(map[string]interface{})
	for name, block := range d.Blocks {
		result[name] = block.ToDict()
	}
	return result
}

// ToJSON converts the document to JSON
func (d *Document) ToJSON() (string, error) {
	result := make(map[string]interface{})
	for name, block := range d.Blocks {
		rows := make([]map[string]interface{}, len(block.Rows))
		for i, row := range block.Rows {
			rowMap := make(map[string]interface{})
			for k, v := range row {
				rowMap[k] = v.Interface()
			}
			rows[i] = rowMap
		}
		result[name] = rows
	}
	bytes, err := json.MarshalIndent(result, "", "  ")
	if err != nil {
		return "", err
	}
	return string(bytes), nil
}

// Parser handles parsing ISON text into Document structures
type Parser struct {
	text  string
	lines []string
	pos   int
}

// Parse parses an ISON string into a Document
func Parse(text string) (*Document, error) {
	p := &Parser{
		text:  text,
		lines: splitLines(text),
		pos:   0,
	}
	return p.parse()
}

// Load loads and parses an ISON file
func Load(path string) (*Document, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(string(data))
}

// DumpsOptions configures serialization behavior
type DumpsOptions struct {
	AlignColumns bool   // Pad columns for visual alignment
	Delimiter    string // Column separator (default: " ")
}

// DefaultDumpsOptions returns default serialization options
func DefaultDumpsOptions() DumpsOptions {
	return DumpsOptions{
		AlignColumns: false,
		Delimiter:    " ",
	}
}

// Dump serializes a Document and writes it to a file
func Dump(doc *Document, path string) error {
	text, err := Dumps(doc)
	if err != nil {
		return err
	}
	return os.WriteFile(path, []byte(text), 0644)
}

// DumpWithOptions serializes a Document with options and writes to a file
func DumpWithOptions(doc *Document, path string, opts DumpsOptions) error {
	text, err := DumpsWithOptions(doc, opts)
	if err != nil {
		return err
	}
	return os.WriteFile(path, []byte(text), 0644)
}

func splitLines(text string) []string {
	lines := strings.Split(text, "\n")
	result := []string{}
	for _, line := range lines {
		result = append(result, strings.TrimRight(line, "\r"))
	}
	return result
}

func (p *Parser) parse() (*Document, error) {
	doc := NewDocument()

	for p.pos < len(p.lines) {
		line := strings.TrimSpace(p.lines[p.pos])

		// Skip empty lines and comments
		if line == "" || strings.HasPrefix(line, "#") {
			p.pos++
			continue
		}

		// Check for block header
		if strings.Contains(line, ".") && !strings.HasPrefix(line, "\"") {
			parts := strings.SplitN(line, ".", 2)
			if len(parts) == 2 && isValidKind(parts[0]) {
				block, err := p.parseBlock(parts[0], parts[1])
				if err != nil {
					return nil, err
				}
				doc.AddBlock(block)
				continue
			}
		}

		p.pos++
	}

	return doc, nil
}

// isValidKind reports whether kind can start a block header. Any identifier
// is accepted, not only table/object/meta: the kind is just a label the
// application chooses, and a reader that dropped unknown kinds would lose
// whole blocks without a word.
func isValidKind(kind string) bool {
	return headerPartPattern.MatchString(kind)
}

// startsNewBlock reports whether a line inside a block begins the next block:
// a lone token shaped like "kind.name". A header-shaped token that is
// accompanied by others is ordinary row data, and a quoted one never matches
// because the quote is not an identifier character.
func startsNewBlock(line string) bool {
	if !strings.Contains(line, ".") || len(strings.Fields(line)) != 1 {
		return false
	}
	return looksLikeBlockHeader(line)
}

func (p *Parser) parseBlock(kind, name string) (*Block, error) {
	block := NewBlock(kind, name)
	p.pos++

	// Parse field definitions (next non-empty, non-comment line)
	for p.pos < len(p.lines) {
		line := strings.TrimSpace(p.lines[p.pos])
		if line == "" || strings.HasPrefix(line, "#") {
			p.pos++
			continue
		}
		break
	}

	if p.pos >= len(p.lines) {
		return block, nil
	}

	// Parse fields
	fieldsLine := strings.TrimSpace(p.lines[p.pos])
	fields := tokenizeLine(fieldsLine)
	for _, field := range fields {
		name, typeHint := parseFieldDef(field)
		block.AddField(name, typeHint)
	}
	p.pos++

	// Parse rows
	inSummary := false
	for p.pos < len(p.lines) {
		line := strings.TrimSpace(p.lines[p.pos])

		// Empty line ends block
		if line == "" {
			p.pos++
			break
		}

		// Comment
		if strings.HasPrefix(line, "#") {
			p.pos++
			continue
		}

		// New block starts
		if startsNewBlock(line) {
			break
		}

		// Summary separator
		if line == "---" {
			inSummary = true
			p.pos++
			continue
		}

		// Parse row. Quoted tokens are always data; an unquoted token that
		// starts with '#' begins an inline comment.
		tokens, quotedFlags := tokenizeLineWithQuotes(line)
		keep := stripInlineComment(tokens, quotedFlags)
		tokens = tokens[:keep]
		quotedFlags = quotedFlags[:keep]
		if err := checkExtraTokens(tokens, len(block.Fields), p.pos+1); err != nil {
			return nil, err
		}

		row := make(Row)
		for i, fieldInfo := range block.Fields {
			if i < len(tokens) {
				row[fieldInfo.Name] = parseISONLValue(tokens[i], quotedFlags[i], fieldInfo.TypeHint)
			} else {
				row[fieldInfo.Name] = Null() // Missing trailing value pads null
			}
		}

		if inSummary {
			block.SummaryRow = row
		} else {
			block.AddRow(row)
		}
		p.pos++
	}

	return block, nil
}

func parseFieldDef(field string) (name, typeHint string) {
	if idx := strings.Index(field, ":"); idx > 0 {
		return field[:idx], field[idx+1:]
	}
	return field, ""
}

func tokenizeLine(line string) []string {
	tokens, _ := tokenizeLineWithQuotes(line)
	return tokens
}

// tokenizeLineWithQuotes tokenizes a line and also reports, per token, whether
// it was quoted. Quoting information lets the ISONL parser keep quoted tokens
// like "123" or "true" as strings instead of re-inferring their type.
func tokenizeLineWithQuotes(line string) ([]string, []bool) {
	tokens := []string{}
	quoted := []bool{}
	current := strings.Builder{}
	inQuotes := false
	escaped := false
	tokenQuoted := false

	flush := func() {
		tokens = append(tokens, current.String())
		quoted = append(quoted, tokenQuoted)
		current.Reset()
		tokenQuoted = false
	}

	for i := 0; i < len(line); i++ {
		ch := line[i]

		if escaped {
			switch ch {
			case 'n':
				current.WriteByte('\n')
			case 't':
				current.WriteByte('\t')
			case 'r':
				current.WriteByte('\r')
			case '"':
				current.WriteByte('"')
			case '\\':
				current.WriteByte('\\')
			case '|':
				current.WriteByte('|')
			default:
				current.WriteByte(ch)
			}
			escaped = false
			continue
		}

		if ch == '\\' && inQuotes {
			escaped = true
			continue
		}

		if ch == '"' {
			inQuotes = !inQuotes
			tokenQuoted = true
			continue
		}

		if !inQuotes && (ch == ' ' || ch == '\t') {
			if tokenQuoted || current.Len() > 0 {
				flush()
			}
			continue
		}

		current.WriteByte(ch)
	}

	if tokenQuoted || current.Len() > 0 {
		flush()
	}

	return tokens, quoted
}

var (
	integerPattern = regexp.MustCompile(`^-?[0-9]+$`)
	floatPattern   = regexp.MustCompile(`^-?[0-9]+\.[0-9]+$`)
)

var refPattern = regexp.MustCompile(`^:([A-Z_]+):(.+)$|^:([a-z_][a-z0-9_]*):(.+)$|^:(.+)$`)

func parseValue(token string, typeHint string) Value {
	// Null
	if token == "~" || token == "null" || token == "NULL" {
		return Null()
	}

	// Boolean
	if token == "true" || token == "TRUE" {
		return Bool(true)
	}
	if token == "false" || token == "FALSE" {
		return Bool(false)
	}

	// Reference
	if strings.HasPrefix(token, ":") {
		ref := parseReference(token)
		return Ref(ref)
	}

	// Type hint handling
	switch typeHint {
	case "int":
		if integerPattern.MatchString(token) {
			return BigInt(token)
		}
	case "float":
		// Only the plain grammar (-?digits or -?digits.digits). ParseFloat alone
		// would also take an exponent, a sign, nan/inf and hex floats, which no
		// other reader turns into a number.
		if integerPattern.MatchString(token) || floatPattern.MatchString(token) {
			if v, err := strconv.ParseFloat(token, 64); err == nil {
				return Float(v)
			}
		}
	case "bool":
		if token == "true" || token == "1" {
			return Bool(true)
		}
		if token == "false" || token == "0" {
			return Bool(false)
		}
	case "string":
		return String(token)
	case "ref":
		if strings.HasPrefix(token, ":") {
			return Ref(parseReference(token))
		}
		return String(token)
	}

	// Auto-inference, by the same patterns every ISON reader uses. No reader
	// takes an exponent, a leading '+', a bare '.5' or '1.', or nan/inf, so
	// those stay strings (and are quoted on output, see looksLikeNumber).
	// An integer outside int64 is read exactly rather than as a float.
	if integerPattern.MatchString(token) {
		return BigInt(token)
	}
	if floatPattern.MatchString(token) {
		if v, err := strconv.ParseFloat(token, 64); err == nil {
			return Float(v)
		}
	}

	// Default to string
	return String(token)
}

func parseReference(token string) Reference {
	if !strings.HasPrefix(token, ":") {
		return Reference{ID: token}
	}

	token = token[1:] // Remove leading :
	parts := strings.SplitN(token, ":", 2)

	if len(parts) == 1 {
		return Reference{ID: parts[0]}
	}

	namespace := parts[0]
	id := parts[1]

	// Check if it's a relationship (all uppercase)
	if strings.ToUpper(namespace) == namespace && len(namespace) > 0 {
		isUpper := true
		for _, r := range namespace {
			if r != '_' && (r < 'A' || r > 'Z') {
				isUpper = false
				break
			}
		}
		if isUpper {
			return Reference{ID: id, Relationship: namespace}
		}
	}

	return Reference{ID: id, Namespace: namespace}
}

// Dumps serializes a Document back to ISON format.
//
// Returns an error when a block or field name has no unambiguous ISON
// encoding. Such a name cannot be written and read back as itself, so emitting
// it would produce a file that silently parses as different data.
func Dumps(doc *Document) (string, error) {
	return DumpsWithOptions(doc, DefaultDumpsOptions())
}

// DumpsWithOptions serializes a Document with specified options.
func DumpsWithOptions(doc *Document, opts DumpsOptions) (string, error) {
	for _, name := range doc.Order {
		if err := validateBlockNames(doc.Blocks[name]); err != nil {
			return "", err
		}
		if err := validateRowReferences(doc.Blocks[name], referenceForbiddenISON); err != nil {
			return "", err
		}
	}

	var sb strings.Builder
	delim := opts.Delimiter
	if delim == "" {
		delim = " "
	}

	for i, name := range doc.Order {
		if i > 0 {
			sb.WriteString("\n")
		}

		block := doc.Blocks[name]
		sb.WriteString(fmt.Sprintf("%s.%s\n", block.Kind, block.Name))

		// Write field headers
		for j, field := range block.Fields {
			if j > 0 {
				sb.WriteString(delim)
			}
			if field.TypeHint != "" {
				sb.WriteString(fmt.Sprintf("%s:%s", field.Name, field.TypeHint))
			} else {
				sb.WriteString(field.Name)
			}
		}
		sb.WriteString("\n")

		// Calculate column widths for alignment
		widths := make([]int, len(block.Fields))
		for i, field := range block.Fields {
			w := len(field.Name)
			if field.TypeHint != "" {
				w += len(field.TypeHint) + 1
			}
			widths[i] = w
		}
		for _, row := range block.Rows {
			for i, field := range block.Fields {
				if val, ok := row[field.Name]; ok {
					w := len(val.ToISON())
					if w > widths[i] {
						widths[i] = w
					}
				}
			}
		}

		// Write rows
		for _, row := range block.Rows {
			for j, field := range block.Fields {
				if j > 0 {
					sb.WriteString(delim)
				}
				if val, ok := row[field.Name]; ok {
					sb.WriteString(val.ToISON())
				} else {
					sb.WriteString("null")
				}
			}
			sb.WriteString("\n")
		}

		// Write summary if present
		if block.SummaryRow != nil {
			sb.WriteString("---\n")
			for j, field := range block.Fields {
				if j > 0 {
					sb.WriteString(delim)
				}
				if val, ok := block.SummaryRow[field.Name]; ok {
					sb.WriteString(val.ToISON())
				} else {
					sb.WriteString("null")
				}
			}
			sb.WriteString("\n")
		}
	}

	// No trailing newline: ison-py, ison-js, ison-ts and ison-cs all end
	// output at the last row, and canonical byte-identity requires agreement.
	return strings.TrimRight(sb.String(), "\n"), nil
}

// DumpsCanonical serializes a Document to canonical ISON format.
// Canonical form sorts blocks ordinal-string by kind.name, rows within each
// block ordinal-string by the first column value (the key), produces output
// with single-space delimiter and no alignment, yielding byte-identical output
// across implementations for the same logical data.
// Empty blocks (no fields) are skipped.
func DumpsCanonical(doc *Document) (string, error) {
	for _, name := range doc.Order {
		if err := validateBlockNames(doc.Blocks[name]); err != nil {
			return "", err
		}
		if err := validateRowReferences(doc.Blocks[name], referenceForbiddenISON); err != nil {
			return "", err
		}
	}

	// Sort block names by kind.name (ordinal-string comparison)
	blockKeys := make([]string, 0, len(doc.Blocks))
	for _, name := range doc.Order {
		block := doc.Blocks[name]
		blockKeys = append(blockKeys, fmt.Sprintf("%s.%s", block.Kind, block.Name))
	}
	sort.Strings(blockKeys)

	// Serialize each block canonically (skip empty blocks)
	blocksOutput := []string{}
	for _, key := range blockKeys {
		// Extract name from key (everything after the first dot)
		parts := strings.SplitN(key, ".", 2)
		if len(parts) == 2 {
			name := parts[1]
			block := doc.Blocks[name]
			// Skip empty blocks (no fields)
			if len(block.Fields) > 0 {
				blocksOutput = append(blocksOutput, serializeBlockCanonical(block))
			}
		}
	}

	// Join blocks with blank line separator
	return strings.Join(blocksOutput, "\n\n"), nil
}

// sortFieldsCanonical sorts fields for canonical form: id first, then alphabetically by UTF-8 bytes.
//
// Rationale:
// - Canonical form must be order-independent across implementations
// - Go maps have unordered iteration, causing cross-language byte-identity to fail
// - Sorting fields explicitly ensures byte-identical output regardless of how the parser discovered them
// - 'id' hoisted first (anchor for :type:id references); remaining fields sorted by UTF-8 byte comparison
func sortFieldsCanonical(fields []FieldInfo) []FieldInfo {
	var idFields, otherFields []FieldInfo

	for _, field := range fields {
		if field.Name == "id" {
			idFields = append(idFields, field)
		} else {
			otherFields = append(otherFields, field)
		}
	}

	// Sort other fields by UTF-8 bytes using bytes.Compare()
	sort.Slice(otherFields, func(i, j int) bool {
		return bytes.Compare([]byte(otherFields[i].Name), []byte(otherFields[j].Name)) < 0
	})

	// Return: id first (if present), then sorted others
	result := append(idFields, otherFields...)
	return result
}

// serializeBlockCanonical serializes a single block in canonical form (sorted rows and fields, no alignment)
func serializeBlockCanonical(block *Block) string {
	lines := []string{}

	// Header
	lines = append(lines, fmt.Sprintf("%s.%s", block.Kind, block.Name))

	// Sort fields: id first (if present), then alphabetically by UTF-8 bytes
	sortedFields := sortFieldsCanonical(block.Fields)

	// Fields (with type hints if present)
	fieldStrs := []string{}
	for _, field := range sortedFields {
		if field.TypeHint != "" {
			fieldStrs = append(fieldStrs, fmt.Sprintf("%s:%s", field.Name, field.TypeHint))
		} else {
			fieldStrs = append(fieldStrs, field.Name)
		}
	}
	lines = append(lines, strings.Join(fieldStrs, " "))

	// Sort rows by first column value of sorted fields (ordinal-string comparison)
	sortedRows := sortRowsByKeyCanonical(block, sortedFields)

	// Data rows (no alignment, single-space delimiter)
	for _, row := range sortedRows {
		values := []string{}
		for _, field := range sortedFields {
			if val, ok := row[field.Name]; ok {
				values = append(values, val.ToISON())
			} else {
				values = append(values, "null")
			}
		}
		lines = append(lines, strings.TrimRight(strings.Join(values, " "), " "))
	}

	// Summary row (if present)
	if block.SummaryRow != nil {
		lines = append(lines, "---")
		values := []string{}
		for _, field := range sortedFields {
			if val, ok := block.SummaryRow[field.Name]; ok {
				values = append(values, val.ToISON())
			} else {
				values = append(values, "null")
			}
		}
		lines = append(lines, strings.TrimRight(strings.Join(values, " "), " "))
	}

	return strings.Join(lines, "\n")
}

// sortRowsByKey sorts rows ordinal-string by their first column value (the key).
// Rows with null in the key column sort to the end.
func sortRowsByKey(block *Block) []Row {
	if len(block.Rows) == 0 || len(block.Fields) == 0 {
		return block.Rows
	}

	keyFieldName := block.Fields[0].Name
	rows := make([]Row, len(block.Rows))
	copy(rows, block.Rows)

	sort.SliceStable(rows, func(i, j int) bool {
		keyI := rows[i][keyFieldName]
		keyJ := rows[j][keyFieldName]

		// Extract sort values
		iIsNull := keyI.Type == TypeNull
		jIsNull := keyJ.Type == TypeNull
		iVal := valueToString(keyI)
		jVal := valueToString(keyJ)

		// Rows with null key sort to the end
		if iIsNull && jIsNull {
			return false // both null, maintain stable sort
		}
		if iIsNull {
			return false // i is null, goes after j
		}
		if jIsNull {
			return true // j is null, i goes before j
		}

		// Both have values: ordinal-string comparison
		return iVal < jVal
	})

	return rows
}

// sortRowsByKeyCanonical sorts rows ordinal-string by their first column value
// using the canonical (sorted) field order. The row key must be built from the
// canonical field order, not the input order, or row sorting depends on field order.
// Rows with null in the key column sort to the end.
// sortRowsByKeyCanonical orders rows on the FULL canonical field tuple.
//
// Keying on the first column alone left ties resolved by input order, so the
// same logical data serialized to different bytes depending on how the rows
// were built -- which defeats content addressing and prefix stability.
//
// Values compare as UTF-8 bytes via bytes.Compare, matching
// sortFieldsCanonical. Go strings are already UTF-8, so `<` and bytes.Compare
// agree here, but the explicit encoding keeps the two sorts stated in the same
// terms as every other implementation.
func sortRowsByKeyCanonical(block *Block, sortedFields []FieldInfo) []Row {
	if len(block.Rows) == 0 || len(sortedFields) == 0 {
		return block.Rows
	}

	rows := make([]Row, len(block.Rows))
	copy(rows, block.Rows)

	sort.SliceStable(rows, func(i, j int) bool {
		for _, field := range sortedFields {
			vi := rows[i][field.Name]
			vj := rows[j][field.Name]

			// Nulls sort last at EVERY position, not only the key column.
			iIsNull := vi.Type == TypeNull
			jIsNull := vj.Type == TypeNull
			if iIsNull && jIsNull {
				continue
			}
			if iIsNull {
				return false
			}
			if jIsNull {
				return true
			}

			// strings.Compare is byte-wise on Go's UTF-8 strings, so this
			// matches bytes.Compare without allocating a []byte per value on
			// every comparison.
			cmp := strings.Compare(valueToString(vi), valueToString(vj))
			if cmp != 0 {
				return cmp < 0
			}
		}
		return false
	})

	return rows
}

// valueToString converts a Value to its string representation for ordinal sorting.
func valueToString(v Value) string {
	switch v.Type {
	case TypeNull:
		return ""
	case TypeBool:
		if v.BoolVal {
			return "true"
		}
		return "false"
	case TypeInt:
		return strconv.FormatInt(v.IntVal, 10)
	case TypeBigInt:
		return v.BigIntVal
	case TypeFloat:
		return formatFloat(v.FloatVal)
	case TypeString:
		return v.StringVal
	case TypeReference:
		return v.RefVal.ToISON()
	default:
		return ""
	}
}

// DumpsCanonicalISONL serializes a Document to canonical ISONL format.
// Blocks are sorted ordinal-string by kind.name, rows within each block are
// sorted ordinal-string by the first column value, producing byte-identical
// output across implementations for the same logical data. Returns an error
// if any block fails envelope validation.
func DumpsCanonicalISONL(doc *Document) (string, error) {
	var sb strings.Builder

	// Sort block names by kind.name (ordinal-string comparison)
	blockKeys := make([]string, 0, len(doc.Blocks))
	for _, name := range doc.Order {
		block := doc.Blocks[name]
		blockKeys = append(blockKeys, fmt.Sprintf("%s.%s", block.Kind, block.Name))
	}
	sort.Strings(blockKeys)

	// Rebuild blocks map with sorted order
	sortedBlocks := make([]*Block, len(blockKeys))
	for i, key := range blockKeys {
		// Extract name from key (everything after the first dot)
		parts := strings.SplitN(key, ".", 2)
		if len(parts) == 2 {
			name := parts[1]
			sortedBlocks[i] = doc.Blocks[name]
		}
	}

	for _, block := range sortedBlocks {
		// Validate envelope
		if err := validateISONLEnvelope(block); err != nil {
			return "", err
		}

		// Canonical form normalizes field order here too, exactly as canonical
		// ISON does. Without it, a document built from a Go map emits fields in
		// whatever order iteration produced.
		sortedFields := sortFieldsCanonical(block.Fields)

		// Build field header
		fieldHeader := strings.Builder{}
		for i, field := range sortedFields {
			if i > 0 {
				fieldHeader.WriteString(" ")
			}
			if field.TypeHint != "" {
				fieldHeader.WriteString(fmt.Sprintf("%s:%s", field.Name, field.TypeHint))
			} else {
				fieldHeader.WriteString(field.Name)
			}
		}
		fields := fieldHeader.String()

		// Sort rows by the first canonical column (ordinal-string comparison)
		sortedRows := sortRowsByKeyCanonical(block, sortedFields)

		// Write each row as a separate line
		for _, row := range sortedRows {
			sb.WriteString(fmt.Sprintf("%s.%s|%s|", block.Kind, block.Name, fields))
			for i, field := range sortedFields {
				if i > 0 {
					sb.WriteString(" ")
				}
				if val, ok := row[field.Name]; ok {
					sb.WriteString(valueToISONL(val))
				} else {
					sb.WriteString("null")
				}
			}
			sb.WriteString("\n")
		}
	}

	return strings.TrimRight(sb.String(), "\n"), nil
}

// headerPartPattern matches one half of a "kind.name" block header.
var headerPartPattern = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_-]*$`)

// looksLikeBlockHeader reports whether s would be mistaken for a "kind.name"
// block header when emitted unquoted as the only token on a line: exactly one
// '.', with both halves shaped like identifiers (e.g. "object.config").
func looksLikeBlockHeader(s string) bool {
	parts := strings.Split(s, ".")
	if len(parts) != 2 {
		return false
	}
	return headerPartPattern.MatchString(parts[0]) && headerPartPattern.MatchString(parts[1])
}

// looksLikeNumber reports whether Python's float(s) would accept s, which is
// the rule every port follows for quoting a string that could be taken for a
// number: an optional sign, then nan/inf/infinity in any case, or digits with
// single '_' between digits, an optional '.' and fraction, and an optional
// exponent ("1e5", "+1", "1.", ".5", "1_000", "8.95E-14"). A digit is any
// Unicode decimal digit (category Nd), but not other numerics ("²", "½") or
// the Arabic decimal separator U+066B. Hex ("0x1F") is not a number here,
// though strconv.ParseFloat accepts it.
func looksLikeNumber(s string) bool {
	r := []rune(s)
	i := 0
	if i < len(r) && (r[i] == '+' || r[i] == '-') {
		i++
	}
	rest := r[i:]
	if len(rest) == 0 {
		return false
	}
	switch strings.ToLower(string(rest)) {
	case "nan", "inf", "infinity":
		return true
	}

	// digits consumes digit ('_'? digit)* from pos and returns the new
	// position, or pos if there was no digit.
	digits := func(pos int) int {
		if pos >= len(rest) || !unicode.Is(unicode.Nd, rest[pos]) {
			return pos
		}
		pos++
		for pos < len(rest) {
			if unicode.Is(unicode.Nd, rest[pos]) {
				pos++
			} else if rest[pos] == '_' && pos+1 < len(rest) && unicode.Is(unicode.Nd, rest[pos+1]) {
				pos += 2
			} else {
				break
			}
		}
		return pos
	}

	p := digits(0)
	intDigits := p > 0
	fracDigits := false
	if p < len(rest) && rest[p] == '.' {
		q := digits(p + 1)
		fracDigits = q > p+1
		p = q
	}
	if !intDigits && !fracDigits {
		return false
	}
	if p < len(rest) && (rest[p] == 'e' || rest[p] == 'E') {
		p++
		if p < len(rest) && (rest[p] == '+' || rest[p] == '-') {
			p++
		}
		q := digits(p)
		if q == p {
			return false
		}
		p = q
	}
	return p == len(rest)
}

// looksLikeSummarySeparator reports whether s would be read as the "---"
// summary separator when emitted unquoted as the first token on a line. This
// reader takes only a line that is exactly "---", but ison-py, ison-js,
// ison-cs and ison-cpp take any line starting with it, and a value is quoted if
// any reader would misread it.
func looksLikeSummarySeparator(s string) bool {
	return strings.HasPrefix(s, "---")
}

// isISONWhitespace reports whether some ISON reader treats r as whitespace.
//
// Every reader trims each line before reading it, with its language's own
// Unicode-aware trim, so whitespace at either end of a line is lost. A value
// holding any of these characters is therefore quoted, and a name holding one
// is refused. The set is the union across the seven implementations, so that
// all of them quote the same values and emit the same bytes:
//
//   - Unicode White_Space: unicode.IsSpace here, char::is_whitespace in Rust,
//     char.IsWhiteSpace in C#. Includes U+0085, U+00A0, U+2028, U+3000.
//   - U+001C..U+001F: Python's str.strip removes them.
//   - U+FEFF: JavaScript's String.prototype.trim removes it.
func isISONWhitespace(r rune) bool {
	return unicode.IsSpace(r) || (r >= 0x1c && r <= 0x1f) || r == 0xfeff
}

// hasISONWhitespace reports whether s holds any character isISONWhitespace
// accepts.
func hasISONWhitespace(s string) bool {
	return strings.IndexFunc(s, isISONWhitespace) >= 0
}

// quoteISONIfNeeded quotes and escapes a string for regular ISON output if
// leaving it bare would corrupt the row structure or change its parsed type:
// whitespace (as isISONWhitespace defines it) and quotes, a leading "---" that
// would read as the summary separator, '\r' and '\\' (which the escape chain must encode),
// keyword and number-like strings, reference-like ':' prefixes, a leading
// '#' that would otherwise start a comment and silently lose data, and
// "kind.name" shapes that would otherwise start a new block.
func quoteISONIfNeeded(s string) string {
	if s == "" {
		return `""`
	}

	needsQuote := hasISONWhitespace(s) ||
		strings.ContainsAny(s, "\"\\") ||
		s == "true" || s == "false" || s == "null" ||
		s == "TRUE" || s == "FALSE" || s == "NULL" || s == "~" ||
		strings.HasPrefix(s, ":") ||
		strings.HasPrefix(s, "#") ||
		looksLikeBlockHeader(s) ||
		looksLikeSummarySeparator(s)
	if !needsQuote {
		// Number-like strings must stay strings after re-parsing
		needsQuote = looksLikeNumber(s)
	}
	if !needsQuote {
		return s
	}

	escaped := strings.ReplaceAll(s, "\\", "\\\\")
	escaped = strings.ReplaceAll(escaped, "\"", "\\\"")
	escaped = strings.ReplaceAll(escaped, "\n", "\\n")
	escaped = strings.ReplaceAll(escaped, "\t", "\\t")
	escaped = strings.ReplaceAll(escaped, "\r", "\\r")
	return "\"" + escaped + "\""
}

// stripInlineComment returns the number of leading tokens that are data: an
// unquoted token whose first character is '#' begins an inline comment,
// discarding it and every token after it. Quoted tokens are always data.
func stripInlineComment(tokens []string, quoted []bool) int {
	for i, token := range tokens {
		if !quoted[i] && strings.HasPrefix(token, "#") {
			return i
		}
	}
	return len(tokens)
}

// checkExtraTokens rejects rows that have more values than fields instead of
// silently truncating them. Missing trailing values are still allowed (they
// pad as null); only surplus values are an error.
func checkExtraTokens(tokens []string, fieldCount, lineNum int) error {
	if len(tokens) <= fieldCount {
		return nil
	}
	return fmt.Errorf("line %d: row has %d values but only %d fields (extra value: %q)",
		lineNum, len(tokens), fieldCount, tokens[fieldCount])
}

func padRight(s string, width int) string {
	if len(s) >= width {
		return s
	}
	return s + strings.Repeat(" ", width-len(s))
}

// nameCharForbidden reports the characters a block kind or name may not
// contain; fieldCharForbidden adds the two the field header gives meaning to.
//
// Names from Parse are safe by construction - the parser could not have
// produced them otherwise - with one exception: a header can carry whitespace
// other than space and tab in a name ("t\u3000 id", "id a\u00a0b"), and that
// name is refused below. These rules exist for the other path: a Document
// built in code whose names never had to survive a parse.
//
//	whitespace   as isISONWhitespace defines it. Space and tab separate the
//	             field header, so "first name" reads back as two fields;
//	             newline and CR end the header line. Other whitespace at a
//	             name's edge parses, but every reader trims the line, so it
//	             is lost when that name lands last on the header line - and
//	             canonical sorting, not the author, decides which name that
//	             is. Edge whitespace must therefore be refused. Internal
//	             whitespace is refused too, for a simple rule and because the
//	             ison-ts ISONL reader splits fields on \s+.
//	':'          separates a field name from its type ("id:int")
//	'|'          the ISONL field delimiter
//	'#'          a comment, but only line-initial - "a#b" is unambiguous and
//	             stays legal, so that is a prefix rule below rather than a
//	             character listed here
//
// '.' is deliberately absent for field names: dotted keys address nested
// values and flat keys containing dots round-trip correctly.
func nameCharForbidden(r rune) bool {
	return isISONWhitespace(r)
}

func fieldCharForbidden(r rune) bool {
	return nameCharForbidden(r) || r == ':' || r == '|'
}

// describeChar names a character for an error message.
func describeChar(r rune) string {
	switch r {
	case ' ':
		return "a space"
	case '\t':
		return "a tab"
	case '\n':
		return "a newline"
	case '\r':
		return "a carriage return"
	default:
		if isISONWhitespace(r) {
			return fmt.Sprintf("whitespace U+%04X", r)
		}
		return fmt.Sprintf("%q", r)
	}
}

// validateFieldName rejects a field name that cannot be written and read back
// unchanged.
func validateFieldName(name string) error {
	if i := strings.IndexFunc(name, fieldCharForbidden); i >= 0 {
		r, _ := utf8.DecodeRuneInString(name[i:])
		return fmt.Errorf("field name %q contains %s, which has no unambiguous ISON encoding",
			name, describeChar(r))
	}
	if strings.HasPrefix(name, "#") {
		return fmt.Errorf("field name %q starts with '#', which begins a comment; '#' elsewhere in a name is fine", name)
	}
	if name == "" {
		return fmt.Errorf("field name is empty")
	}
	return nil
}

// validateBlockName rejects a block header that cannot be written and read back
// unchanged.
func validateBlockName(kind, name string) error {
	for _, part := range []struct{ label, value string }{{"kind", kind}, {"name", name}} {
		if i := strings.IndexFunc(part.value, nameCharForbidden); i >= 0 {
			r, _ := utf8.DecodeRuneInString(part.value[i:])
			return fmt.Errorf("block %s %q contains %s, which has no unambiguous ISON encoding",
				part.label, part.value, describeChar(r))
		}
		if part.value == "" {
			return fmt.Errorf("block %s is empty", part.label)
		}
	}
	// The header splits on the first '.', so a dot in the kind would move the
	// boundary and rename the block. A dot in the name survives.
	if strings.Contains(kind, ".") {
		return fmt.Errorf("block kind %q contains '.', which separates kind from name", kind)
	}
	return nil
}

// validateBlockNames validates every name a block will emit.
func validateBlockNames(block *Block) error {
	if err := validateBlockName(block.Kind, block.Name); err != nil {
		return err
	}
	for _, field := range block.Fields {
		if err := validateFieldName(field.Name); err != nil {
			return err
		}
	}
	return nil
}

// A reference emits as ":type:id" with no quoting. Every other value type
// passes through the quoting rules, so a string holding a space is quoted and
// survives; a reference has no such escape and the raw characters land in the
// row. Whitespace therefore splits the row into extra columns, and a newline
// ends it early - which truncates the reference silently.
//
// Each form rejects exactly what it cannot parse, and nothing more. That is
// what keeps the invariant that anything obtained by parsing can be written
// back: a reference the reader could produce is always one the writer accepts.
//
//	ISON    whitespace only
//	ISONL   whitespace and '|', because ISONL ends the field at a pipe
//
// '|' is deliberately NOT rejected for ISON: ":p:a|b" parses there and reads
// back correctly, so refusing to write it would make a valid file readable but
// not writable.
//
// Other whitespace, as isISONWhitespace defines it, is refused only at the
// edge of a part, in both forms. Every reader trims the line, so whitespace at
// the end of a reference that lands last on it is lost: ":a\u3000" reads back
// as ":a". Only that one edge is ever reached by the trim, but every part's
// edges are refused, for one simple rule. This is the one place the invariant
// above gives way: ":a\u3000 x" parses, and its reference cannot be written
// back, because the canonical field order decides which reference lands last.
// Whitespace inside a part is never trimmed and stays legal.
const (
	referenceForbiddenISON  = " \t\n\r"
	referenceForbiddenISONL = referenceForbiddenISON + "|"
)

// validateReference rejects a reference that cannot be written and read back
// unchanged.
func validateReference(ref Reference, forbidden string) error {
	for _, part := range []struct{ label, value string }{
		{"id", ref.ID},
		{"type", ref.GetNamespace()},
	} {
		if i := strings.IndexAny(part.value, forbidden); i >= 0 {
			return fmt.Errorf(
				"reference %s %q contains %s; a reference is written as ':type:id' with no quoting, so it has no unambiguous ISON encoding",
				part.label, part.value, describeChar(rune(part.value[i])))
		}
		if edge, r, ok := referenceEdgeWhitespace(part.value); ok {
			return fmt.Errorf(
				"reference %s %q %s with %s; every reader trims the line, so whitespace at the edge of a reference part has no unambiguous ISON encoding",
				part.label, part.value, edge, describeChar(r))
		}
	}
	if ref.ID == "" {
		return fmt.Errorf("reference id is empty")
	}
	return nil
}

// referenceEdgeWhitespace reports the whitespace rune at either edge of a
// reference part, and which edge it is on.
func referenceEdgeWhitespace(value string) (string, rune, bool) {
	if r, _ := utf8.DecodeRuneInString(value); value != "" && isISONWhitespace(r) {
		return "starts", r, true
	}
	if r, _ := utf8.DecodeLastRuneInString(value); value != "" && isISONWhitespace(r) {
		return "ends", r, true
	}
	return "", 0, false
}

// validateRowReferences checks every reference a block will emit.
func validateRowReferences(block *Block, forbidden string) error {
	for _, row := range block.Rows {
		for _, v := range row {
			if v.Type == TypeReference {
				if err := validateReference(v.RefVal, forbidden); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// isonlEnvelopeForbidden lists the characters that would corrupt the line
// structure if they appeared raw in the envelope (kind, name, or field names).
const isonlEnvelopeForbidden = "|\"\\ \t\n\r"

// validateISONLEnvelope rejects kind/name/fields that cannot survive an ISONL
// round-trip. Values are escaped, but the envelope is written raw, so it must
// be free of delimiters and whitespace.
func validateISONLEnvelope(block *Block) error {
	// The shared ISON name rules apply here too - a name unwritable in ISON is
	// unwritable in ISONL. ISONL then adds two of its own, for different
	// reasons: the quote, which it genuinely cannot parse in an envelope, and
	// the backslash, which it CAN parse but which is kept out of the raw
	// envelope as a deliberate guard - it is the escape character inside
	// values. See ISONCS.md, 'Where ISONL is stricter'.
	if err := validateBlockNames(block); err != nil {
		return err
	}
	if err := validateRowReferences(block, referenceForbiddenISONL); err != nil {
		return err
	}

	for _, part := range []struct{ label, value string }{
		{"kind", block.Kind},
		{"name", block.Name},
	} {
		if part.value == "" {
			return fmt.Errorf("ISONL block %s must be non-empty", part.label)
		}
		if strings.ContainsAny(part.value, isonlEnvelopeForbidden) {
			return fmt.Errorf("ISONL block %s %q contains characters that cannot be serialized (pipe, quote, backslash, or whitespace)", part.label, part.value)
		}
	}
	if strings.Contains(block.Kind, ".") {
		return fmt.Errorf("ISONL block kind %q must not contain '.'", block.Kind)
	}
	if strings.HasPrefix(block.Kind, "#") {
		return fmt.Errorf("ISONL block kind %q must not start with '#'", block.Kind)
	}
	for _, field := range block.Fields {
		if field.Name == "" {
			return fmt.Errorf("ISONL field names must be non-empty")
		}
		if strings.ContainsAny(field.Name, isonlEnvelopeForbidden) {
			return fmt.Errorf("ISONL field name %q contains characters that cannot be serialized (pipe, quote, backslash, or whitespace)", field.Name)
		}
	}
	return nil
}

// valueToISONL converts a Value to its ISONL string representation. Unlike
// Value.ToISON, string values are quoted whenever they could be misparsed on
// the way back in (pipes, backslashes, CR, keywords, number-like, etc.).
func valueToISONL(v Value) string {
	if v.Type == TypeString {
		return quoteISONLIfNeeded(v.StringVal)
	}
	return v.ToISON()
}

// quoteISONLIfNeeded quotes and escapes a string for ISONL output if leaving
// it bare would corrupt the line structure or change its parsed type.
func quoteISONLIfNeeded(s string) string {
	if s == "" {
		return `""`
	}

	needsQuote := hasISONWhitespace(s) ||
		strings.ContainsAny(s, "\"\\|") ||
		s == "true" || s == "false" || s == "null" ||
		s == "TRUE" || s == "FALSE" || s == "NULL" || s == "~" ||
		strings.HasPrefix(s, ":") ||
		strings.HasPrefix(s, "#")
	if !needsQuote {
		// Number-like strings must stay strings after re-parsing
		needsQuote = looksLikeNumber(s)
	}
	if !needsQuote {
		return s
	}

	escaped := strings.ReplaceAll(s, "\\", "\\\\")
	escaped = strings.ReplaceAll(escaped, "\"", "\\\"")
	escaped = strings.ReplaceAll(escaped, "\n", "\\n")
	escaped = strings.ReplaceAll(escaped, "\t", "\\t")
	escaped = strings.ReplaceAll(escaped, "\r", "\\r")
	escaped = strings.ReplaceAll(escaped, "|", "\\|")
	return "\"" + escaped + "\""
}

// DumpsISONL serializes a Document to ISONL (line-based streaming format).
// It returns an error if any block's kind, name, or field names contain
// characters that cannot survive an ISONL round-trip.
func DumpsISONL(doc *Document) (string, error) {
	var sb strings.Builder

	for _, name := range doc.Order {
		block := doc.Blocks[name]

		if err := validateISONLEnvelope(block); err != nil {
			return "", err
		}

		// Build field header
		fieldHeader := strings.Builder{}
		for i, field := range block.Fields {
			if i > 0 {
				fieldHeader.WriteString(" ")
			}
			if field.TypeHint != "" {
				fieldHeader.WriteString(fmt.Sprintf("%s:%s", field.Name, field.TypeHint))
			} else {
				fieldHeader.WriteString(field.Name)
			}
		}
		fields := fieldHeader.String()

		// Write each row as a separate line
		for _, row := range block.Rows {
			sb.WriteString(fmt.Sprintf("%s.%s|%s|", block.Kind, block.Name, fields))
			for i, field := range block.Fields {
				if i > 0 {
					sb.WriteString(" ")
				}
				if val, ok := row[field.Name]; ok {
					sb.WriteString(valueToISONL(val))
				} else {
					sb.WriteString("null")
				}
			}
			sb.WriteString("\n")
		}
	}

	return strings.TrimRight(sb.String(), "\n"), nil
}

// splitISONLSections splits an ISONL line on unquoted pipe characters.
// Inside quotes a backslash consumes the following byte as an escape pair, so
// a value ending in an escaped backslash ("x \\") cannot desync the quote
// tracking and let a later pipe split in the wrong place.
func splitISONLSections(line string) []string {
	sections := []string{}
	current := strings.Builder{}
	inQuotes := false

	for i := 0; i < len(line); {
		ch := line[i]

		if inQuotes && ch == '\\' && i+1 < len(line) {
			// Consume the escape pair verbatim
			current.WriteByte(ch)
			current.WriteByte(line[i+1])
			i += 2
			continue
		}

		if ch == '"' {
			inQuotes = !inQuotes
			current.WriteByte(ch)
		} else if ch == '|' && !inQuotes {
			sections = append(sections, strings.TrimSpace(current.String()))
			current.Reset()
		} else {
			current.WriteByte(ch)
		}

		i++
	}

	sections = append(sections, strings.TrimSpace(current.String()))
	return sections
}

// parseISONLValue parses a single value token (shared by the regular ISON row
// parser and the ISONL parser). Tokens that were quoted in the source are
// always strings; everything else goes through the normal type inference.
func parseISONLValue(token string, wasQuoted bool, typeHint string) Value {
	if wasQuoted {
		return String(token)
	}
	return parseValue(token, typeHint)
}

// ParseISONL parses ISONL (line-based streaming format)
func ParseISONL(text string) (*Document, error) {
	doc := NewDocument()
	lines := splitLines(text)

	for lineIdx, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}

		parts := splitISONLSections(line)
		if len(parts) != 3 {
			continue
		}

		// Parse block header (kind.name — name may itself contain dots,
		// so split on the first dot only)
		header := parts[0]
		headerParts := strings.SplitN(header, ".", 2)
		if len(headerParts) != 2 {
			continue
		}
		kind := headerParts[0]
		name := headerParts[1]

		// Get or create block
		block, exists := doc.Get(name)
		if !exists {
			block = NewBlock(kind, name)
			doc.AddBlock(block)

			// Parse fields
			fieldTokens := tokenizeLine(parts[1])
			for _, field := range fieldTokens {
				fname, ftype := parseFieldDef(field)
				block.AddField(fname, ftype)
			}
		}

		// Parse row. Quoted tokens are always data; an unquoted token that
		// starts with '#' begins an inline comment.
		tokens, quotedFlags := tokenizeLineWithQuotes(parts[2])
		keep := stripInlineComment(tokens, quotedFlags)
		tokens = tokens[:keep]
		quotedFlags = quotedFlags[:keep]
		if err := checkExtraTokens(tokens, len(block.Fields), lineIdx+1); err != nil {
			return nil, err
		}

		row := make(Row)
		for i, fieldInfo := range block.Fields {
			if i < len(tokens) {
				row[fieldInfo.Name] = parseISONLValue(tokens[i], quotedFlags[i], fieldInfo.TypeHint)
			} else {
				row[fieldInfo.Name] = Null() // Missing trailing value pads null
			}
		}
		block.AddRow(row)
	}

	return doc, nil
}

// LoadISONL loads and parses an ISONL file
func LoadISONL(path string) (*Document, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return ParseISONL(string(data))
}

// DumpISONL serializes a Document and writes it to an ISONL file
func DumpISONL(doc *Document, path string) error {
	text, err := DumpsISONL(doc)
	if err != nil {
		return err
	}
	return os.WriteFile(path, []byte(text), 0644)
}

// ISONToISONL converts ISON format to ISONL format
func ISONToISONL(isonText string) (string, error) {
	doc, err := Parse(isonText)
	if err != nil {
		return "", err
	}
	return DumpsISONL(doc)
}

// ISONLToISON converts ISONL format to ISON format
func ISONLToISON(isonlText string) (string, error) {
	doc, err := ParseISONL(isonlText)
	if err != nil {
		return "", err
	}
	return Dumps(doc)
}

// ISONLRecord represents a single ISONL record (one line)
type ISONLRecord struct {
	Kind   string
	Name   string
	Fields []string
	Values map[string]Value
}

// ISONLStream provides channel-based streaming ISONL parsing
func ISONLStream(reader io.Reader) <-chan ISONLRecord {
	ch := make(chan ISONLRecord, 100)
	go func() {
		defer close(ch)
		scanner := bufio.NewScanner(reader)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}

			parts := splitISONLSections(line)
			if len(parts) != 3 {
				continue
			}

			// Parse block header
			header := parts[0]
			headerParts := strings.SplitN(header, ".", 2)
			if len(headerParts) != 2 {
				continue
			}

			// Parse fields
			fieldTokens := tokenizeLine(parts[1])
			fields := make([]string, len(fieldTokens))
			fieldTypes := make([]string, len(fieldTokens))
			for i, field := range fieldTokens {
				fname, ftype := parseFieldDef(field)
				fields[i] = fname
				fieldTypes[i] = ftype
			}

			// Parse row. Quoted tokens are always data; an unquoted token
			// that starts with '#' begins an inline comment.
			tokens, quotedFlags := tokenizeLineWithQuotes(parts[2])
			keep := stripInlineComment(tokens, quotedFlags)
			tokens = tokens[:keep]
			quotedFlags = quotedFlags[:keep]
			if len(tokens) > len(fields) {
				// No error channel here: skip rows with extra values (like
				// other malformed lines) instead of silently truncating them
				continue
			}

			values := make(map[string]Value)
			for i, fname := range fields {
				if i < len(tokens) {
					values[fname] = parseISONLValue(tokens[i], quotedFlags[i], fieldTypes[i])
				} else {
					values[fname] = Null() // Missing trailing value pads null
				}
			}

			ch <- ISONLRecord{
				Kind:   headerParts[0],
				Name:   headerParts[1],
				Fields: fields,
				Values: values,
			}
		}
	}()
	return ch
}

// ToJSON converts an ISON string directly to JSON
func ToJSON(isonText string) (string, error) {
	doc, err := Parse(isonText)
	if err != nil {
		return "", err
	}
	return doc.ToJSON()
}

// FromJSON converts a JSON string to ISON Document
func FromJSON(jsonText string) (*Document, error) {
	var data map[string]interface{}
	if err := json.Unmarshal([]byte(jsonText), &data); err != nil {
		return nil, err
	}

	doc := NewDocument()

	for name, value := range data {
		switch v := value.(type) {
		case []interface{}:
			// Array of objects = table
			block := NewBlock("table", name)

			// Get fields from first row
			if len(v) > 0 {
				if firstRow, ok := v[0].(map[string]interface{}); ok {
					for key := range firstRow {
						block.AddField(key, "")
					}
				}
			}

			// Add rows
			for _, item := range v {
				if rowData, ok := item.(map[string]interface{}); ok {
					row := make(Row)
					for key, val := range rowData {
						row[key] = interfaceToValue(val)
					}
					block.AddRow(row)
				}
			}

			doc.AddBlock(block)

		case map[string]interface{}:
			// Single object = object block
			block := NewBlock("object", name)
			for key := range v {
				block.AddField(key, "")
			}
			row := make(Row)
			for key, val := range v {
				row[key] = interfaceToValue(val)
			}
			block.AddRow(row)
			doc.AddBlock(block)
		}
	}

	return doc, nil
}

// FromDictOptions configures FromDict behavior
type FromDictOptions struct {
	AutoRefs   bool // Auto-detect and convert foreign keys to References
	SmartOrder bool // Reorder columns for optimal LLM comprehension
	Flatten    bool // Flatten nested objects into separate tables (default: true)
}

// DefaultFromDictOptions returns default FromDict options
func DefaultFromDictOptions() FromDictOptions {
	return FromDictOptions{
		AutoRefs:   false,
		SmartOrder: false,
		Flatten:    true,
	}
}

// smartOrderFields reorders fields for optimal LLM comprehension
// Order priority: id first, then names, then data, then references
func smartOrderFields(fields []string) []string {
	priorityNames := map[string]bool{
		"name": true, "title": true, "label": true,
		"description": true, "display_name": true, "full_name": true,
	}

	var idFields, nameFields, refFields, otherFields []string

	for _, field := range fields {
		fieldLower := strings.ToLower(field)
		if fieldLower == "id" {
			idFields = append(idFields, field)
		} else if priorityNames[fieldLower] {
			nameFields = append(nameFields, field)
		} else if strings.HasSuffix(fieldLower, "_id") && fieldLower != "id" {
			refFields = append(refFields, field)
		} else {
			otherFields = append(otherFields, field)
		}
	}

	result := make([]string, 0, len(fields))
	result = append(result, idFields...)
	result = append(result, nameFields...)
	result = append(result, otherFields...)
	result = append(result, refFields...)
	return result
}

// FromDict creates an ISON Document from a map
func FromDict(data map[string]interface{}) *Document {
	return FromDictWithOptions(data, DefaultFromDictOptions())
}

// isNestedObject checks if value is a nested object (map, not nil)
func isNestedObject(val interface{}) bool {
	if val == nil {
		return false
	}
	_, ok := val.(map[string]interface{})
	return ok
}

// isArrayOfObjects checks if value is an array of objects
func isArrayOfObjects(val interface{}) bool {
	arr, ok := val.([]interface{})
	if !ok || len(arr) == 0 {
		return false
	}
	_, isMap := arr[0].(map[string]interface{})
	return isMap
}

// isArrayOfPrimitives checks if value is an array of primitives
func isArrayOfPrimitives(val interface{}) bool {
	arr, ok := val.([]interface{})
	if !ok {
		return false
	}
	if len(arr) == 0 {
		return true
	}
	_, isMap := arr[0].(map[string]interface{})
	_, isArr := arr[0].([]interface{})
	return !isMap && !isArr
}

// isArrayOfArrays checks if value is an array of arrays
func isArrayOfArrays(val interface{}) bool {
	arr, ok := val.([]interface{})
	if !ok || len(arr) == 0 {
		return false
	}
	_, isArr := arr[0].([]interface{})
	return isArr
}

// FromDictWithOptions creates an ISON Document from a map with options
func FromDictWithOptions(data map[string]interface{}, opts FromDictOptions) *Document {
	doc := NewDocument()
	extraBlocks := []*Block{}
	refCounter := 1

	// Collect all table names for reference detection
	tableNames := make(map[string]bool)
	for name := range data {
		tableNames[name] = true
	}

	// Detect reference fields if auto_refs is enabled
	refFields := make(map[string]string)
	if opts.AutoRefs {
		for tableName, tableData := range data {
			if arr, ok := tableData.([]interface{}); ok && len(arr) > 0 {
				if firstRow, ok := arr[0].(map[string]interface{}); ok {
					for key := range firstRow {
						// Detect _id suffix pattern (e.g., customer_id -> customers)
						if strings.HasSuffix(key, "_id") && key != "id" {
							refType := key[:len(key)-3]
							if tableNames[refType+"s"] || tableNames[refType] {
								refFields[key] = refType
							}
						}
					}
				}
			}
			// Special case: nodes/edges graph pattern
			if tableName == "edges" && tableNames["nodes"] {
				refFields["source"] = "node"
				refFields["target"] = "node"
			}
		}
	}

	// Helper to add to extra blocks
	addToExtraBlock := func(blockName, blockKind string, fields []string, row Row) {
		var existingBlock *Block
		for _, b := range extraBlocks {
			if b.Name == blockName {
				existingBlock = b
				break
			}
		}

		if existingBlock != nil {
			// Add new fields if they don't exist
			existingFieldSet := make(map[string]bool)
			for _, f := range existingBlock.Fields {
				existingFieldSet[f.Name] = true
			}
			for _, k := range fields {
				if !existingFieldSet[k] {
					existingBlock.AddField(k, "")
				}
			}
			existingBlock.AddRow(row)
		} else {
			block := NewBlock(blockKind, blockName)
			for _, f := range fields {
				block.AddField(f, "")
			}
			block.AddRow(row)
			extraBlocks = append(extraBlocks, block)
		}
	}

	// Recursive flatten helper
	var flattenValue func(key string, value interface{}, parentName string, rowID interface{}, parentRef Reference)
	flattenValue = func(key string, value interface{}, parentName string, rowID interface{}, parentRef Reference) {
		nestedName := fmt.Sprintf("%s_%s", parentName, key)

		if isNestedObject(value) {
			// Nested object - create separate block and recurse
			nestedRow := make(Row)
			nestedRow[fmt.Sprintf("%s_id", parentName)] = Ref(parentRef)
			nestedFields := []string{fmt.Sprintf("%s_id", parentName)}

			for nk, nv := range value.(map[string]interface{}) {
				if isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv) {
					flattenValue(nk, nv, nestedName, rowID, parentRef)
				} else {
					nestedRow[nk] = interfaceToValue(nv)
					nestedFields = append(nestedFields, nk)
				}
			}

			if len(nestedRow) > 1 {
				addToExtraBlock(nestedName, "table", nestedFields, nestedRow)
			}

		} else if isArrayOfObjects(value) {
			// Array of objects - create separate table
			for _, item := range value.([]interface{}) {
				itemMap := item.(map[string]interface{})
				nestedRow := make(Row)
				nestedRow[fmt.Sprintf("%s_id", parentName)] = Ref(parentRef)
				nestedFields := []string{fmt.Sprintf("%s_id", parentName)}

				for nk, nv := range itemMap {
					if isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv) {
						flattenValue(nk, nv, nestedName, rowID, parentRef)
					} else {
						nestedRow[nk] = interfaceToValue(nv)
						found := false
						for _, f := range nestedFields {
							if f == nk {
								found = true
								break
							}
						}
						if !found {
							nestedFields = append(nestedFields, nk)
						}
					}
				}

				if len(nestedRow) > 1 {
					addToExtraBlock(nestedName, "table", nestedFields, nestedRow)
				}
			}

		} else if isArrayOfPrimitives(value) {
			// Array of primitives - create separate table with value column
			for _, item := range value.([]interface{}) {
				nestedRow := make(Row)
				nestedRow[fmt.Sprintf("%s_id", parentName)] = Ref(parentRef)
				nestedRow["value"] = interfaceToValue(item)
				addToExtraBlock(nestedName, "table", []string{fmt.Sprintf("%s_id", parentName), "value"}, nestedRow)
			}
		}
	}

	// Flatten a row
	flattenRow := func(rowData map[string]interface{}, parentName string, rowID interface{}) Row {
		flatRow := make(Row)
		parentRef := Reference{ID: fmt.Sprintf("%v", rowID)}

		for key, value := range rowData {
			if opts.Flatten && (isNestedObject(value) || isArrayOfObjects(value) || isArrayOfPrimitives(value)) {
				flattenValue(key, value, parentName, rowID, parentRef)
				// Skip - field is flattened to separate table
			} else if value == nil {
				flatRow[key] = Null()
			} else if opts.AutoRefs {
				// Check if this is a reference field
				if refType, isRef := refFields[key]; isRef {
					switch refVal := value.(type) {
					case int, int64, float64, string:
						flatRow[key] = Ref(Reference{ID: fmt.Sprintf("%v", refVal), Namespace: refType})
						continue
					default:
						_ = refVal
					}
				}
				flatRow[key] = interfaceToValue(value)
			} else {
				flatRow[key] = interfaceToValue(value)
			}
		}

		return flatRow
	}

	// Sort table names for consistent ordering
	names := make([]string, 0, len(data))
	for name := range data {
		names = append(names, name)
	}
	sort.Strings(names)

	for _, name := range names {
		content := data[name]
		switch v := content.(type) {
		case []interface{}:
			if isArrayOfArrays(content) {
				// Array of arrays - create table with generated column names
				maxCols := 0
				for _, row := range v {
					if arr, ok := row.([]interface{}); ok && len(arr) > maxCols {
						maxCols = len(arr)
					}
				}

				block := NewBlock("table", name)
				for i := 0; i < maxCols; i++ {
					block.AddField(fmt.Sprintf("col%d", i+1), "")
				}

				for _, item := range v {
					if arr, ok := item.([]interface{}); ok {
						row := make(Row)
						for i := 0; i < maxCols; i++ {
							fieldName := fmt.Sprintf("col%d", i+1)
							if i < len(arr) {
								row[fieldName] = interfaceToValue(arr[i])
							} else {
								row[fieldName] = Null()
							}
						}
						block.AddRow(row)
					}
				}

				doc.AddBlock(block)

			} else if len(v) > 0 {
				if _, ok := v[0].(map[string]interface{}); ok {
					// Collect all unique fields from flattened rows
					fieldSet := make(map[string]bool)
					fieldOrder := []string{}
					processedRows := []Row{}

					for _, item := range v {
						if rowData, ok := item.(map[string]interface{}); ok {
							// Determine row ID
							var rowID interface{}
							if id, hasID := rowData["id"]; hasID {
								rowID = id
							} else {
								rowID = refCounter
								refCounter++
							}

							// Flatten the row
							flatRow := flattenRow(rowData, name, rowID)

							for key := range flatRow {
								if !fieldSet[key] {
									fieldSet[key] = true
									fieldOrder = append(fieldOrder, key)
								}
							}
							processedRows = append(processedRows, flatRow)
						}
					}

					// Apply smart ordering if enabled
					if opts.SmartOrder {
						fieldOrder = smartOrderFields(fieldOrder)
					}

					block := NewBlock("table", name)
					for _, field := range fieldOrder {
						block.AddField(field, "")
					}

					for _, row := range processedRows {
						block.AddRow(row)
					}

					doc.AddBlock(block)

				} else {
					// Array of primitives - create simple table
					block := NewBlock("table", name)
					block.AddField("value", "")
					for _, item := range v {
						row := make(Row)
						row["value"] = interfaceToValue(item)
						block.AddRow(row)
					}
					doc.AddBlock(block)
				}
			}

		case map[string]interface{}:
			// Single object = object block
			var rowID interface{}
			if id, hasID := v["id"]; hasID {
				rowID = id
			} else {
				rowID = name
			}

			flatRow := flattenRow(v, name, rowID)

			fields := make([]string, 0, len(flatRow))
			for key := range flatRow {
				fields = append(fields, key)
			}
			if opts.SmartOrder {
				fields = smartOrderFields(fields)
			}

			block := NewBlock("object", name)
			for _, key := range fields {
				block.AddField(key, "")
			}
			block.AddRow(flatRow)
			doc.AddBlock(block)
		}
	}

	// Add extra blocks from flattened nested structures
	for _, block := range extraBlocks {
		doc.AddBlock(block)
	}

	return doc
}

func interfaceToValue(v interface{}) Value {
	switch val := v.(type) {
	case nil:
		return Null()
	case bool:
		return Bool(val)
	case float64:
		if val == float64(int64(val)) {
			return Int(int64(val))
		}
		return Float(val)
	case int:
		return Int(int64(val))
	case int64:
		return Int(val)
	case *big.Int:
		return BigInt(val.String())
	case string:
		return String(val)
	default:
		return String(fmt.Sprintf("%v", val))
	}
}
