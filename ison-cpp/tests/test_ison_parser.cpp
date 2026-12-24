/**
 * @file test_ison_parser.cpp
 * @brief Tests for ISON C++ Parser
 *
 * Compile and run:
 *   g++ -std=c++17 -I../include test_ison_parser.cpp -o test_ison
 *   ./test_ison
 *
 * Or with CMake:
 *   mkdir build && cd build
 *   cmake .. && make
 *   ./test_ison_parser
 */

#include "ison_parser.hpp"
#include <iostream>
#include <cassert>
#include <cmath>
#include <clocale>

using namespace ison;

// Test counter
int tests_passed = 0;
int tests_failed = 0;

#define TEST(name) void test_##name()
#define RUN_TEST(name) do { \
    std::cout << "Running " << #name << "... "; \
    try { \
        test_##name(); \
        std::cout << "PASSED" << std::endl; \
        tests_passed++; \
    } catch (const std::exception& e) { \
        std::cout << "FAILED: " << e.what() << std::endl; \
        tests_failed++; \
    } \
} while(0)

// ASSERT throws; it is deliberately NOT the <cassert> assert().
//
// CMake's Release configuration defines NDEBUG, which compiles assert() out
// entirely. A suite written with assert() therefore reports every test passing
// under `ctest -C Release` while checking nothing at all -- a silent false
// pass, not a failure, so nothing about the output looks wrong. That is exactly
// what happened to ison-graph-cpp: 134 assertions vanished in Release and a
// golden-fixture test "passed" against a golden the code no longer matched.
//
// Throwing keeps the check alive in every configuration. Verified by corrupting
// a golden and confirming the Release binary exits non-zero.
#define ASSERT(cond) do { \
    if (!(cond)) throw std::runtime_error("Assertion failed: " #cond); \
} while(0)

#define ASSERT_EQ(a, b) do { \
    if ((a) != (b)) throw std::runtime_error("Assertion failed: " #a " == " #b); \
} while(0)

// =============================================================================
// Basic Parsing Tests
// =============================================================================

TEST(parse_simple_table) {
    std::string ison = R"(table.users
id name email
1 Alice alice@example.com
2 Bob bob@example.com)";

    auto doc = parse(ison);
    ASSERT_EQ(doc.size(), 1);

    auto& users = doc["users"];
    ASSERT_EQ(users.kind, "table");
    ASSERT_EQ(users.name, "users");
    ASSERT_EQ(users.size(), 2);
    ASSERT_EQ(users.fields.size(), 3);

    // Check first row
    ASSERT(is_int(users[0].at("id")));
    ASSERT_EQ(as_int(users[0].at("id")), 1);
    ASSERT_EQ(as_string(users[0].at("name")), "Alice");
    ASSERT_EQ(as_string(users[0].at("email")), "alice@example.com");
}

TEST(parse_object_block) {
    std::string ison = R"(object.config
name version debug
MyApp "1.0" true)";

    auto doc = parse(ison);
    auto& config = doc["config"];

    ASSERT_EQ(config.kind, "object");
    ASSERT_EQ(config.size(), 1);
    ASSERT_EQ(as_string(config[0].at("name")), "MyApp");
    ASSERT_EQ(as_string(config[0].at("version")), "1.0");
    ASSERT(is_bool(config[0].at("debug")));
    ASSERT_EQ(as_bool(config[0].at("debug")), true);
}

TEST(parse_multiple_blocks) {
    std::string ison = R"(table.users
id name
1 Alice
2 Bob

table.orders
id user_id product
101 :1 Widget
102 :2 Gadget)";

    auto doc = parse(ison);
    ASSERT_EQ(doc.size(), 2);
    ASSERT(doc.has("users"));
    ASSERT(doc.has("orders"));
}

// =============================================================================
// Type Inference Tests
// =============================================================================

TEST(type_inference_integer) {
    std::string ison = R"(table.test
value
42
-17
0)";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT(is_int(test[0].at("value")));
    ASSERT_EQ(as_int(test[0].at("value")), 42);
    ASSERT_EQ(as_int(test[1].at("value")), -17);
    ASSERT_EQ(as_int(test[2].at("value")), 0);
}

TEST(type_inference_float) {
    std::string ison = R"(table.test
value
3.14
-2.5
0.0)";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT(is_float(test[0].at("value")));
    ASSERT(std::abs(as_float(test[0].at("value")) - 3.14) < 0.001);
    ASSERT(std::abs(as_float(test[1].at("value")) - (-2.5)) < 0.001);
}

TEST(type_inference_boolean) {
    std::string ison = R"(table.test
active verified
true false)";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT(is_bool(test[0].at("active")));
    ASSERT_EQ(as_bool(test[0].at("active")), true);
    ASSERT_EQ(as_bool(test[0].at("verified")), false);
}

TEST(type_inference_null) {
    std::string ison = R"(table.test
value1 value2
null ~)";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT(is_null(test[0].at("value1")));
    ASSERT(is_null(test[0].at("value2")));
}

TEST(type_inference_string) {
    std::string ison = R"(table.test
name
hello
"quoted string"
"with spaces")";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT(is_string(test[0].at("name")));
    ASSERT_EQ(as_string(test[0].at("name")), "hello");
    ASSERT_EQ(as_string(test[1].at("name")), "quoted string");
    ASSERT_EQ(as_string(test[2].at("name")), "with spaces");
}

// =============================================================================
// Reference Tests
// =============================================================================

TEST(parse_simple_reference) {
    std::string ison = R"(table.orders
id user_id
1 :42)";

    auto doc = parse(ison);
    auto& orders = doc["orders"];

    ASSERT(is_reference(orders[0].at("user_id")));
    const Reference& ref = as_reference(orders[0].at("user_id"));
    ASSERT_EQ(ref.id, "42");
    ASSERT(!ref.type.has_value());
}

TEST(parse_namespaced_reference) {
    std::string ison = R"(table.orders
id user
1 :user:101)";

    auto doc = parse(ison);
    auto& orders = doc["orders"];

    ASSERT(is_reference(orders[0].at("user")));
    const Reference& ref = as_reference(orders[0].at("user"));
    ASSERT_EQ(ref.id, "101");
    ASSERT_EQ(ref.type.value(), "user");
    ASSERT(!ref.is_relationship());
}

TEST(parse_relationship_reference) {
    std::string ison = R"(table.memberships
id relationship
1 :MEMBER_OF:10)";

    auto doc = parse(ison);
    auto& memberships = doc["memberships"];

    const Reference& ref = as_reference(memberships[0].at("relationship"));
    ASSERT_EQ(ref.id, "10");
    ASSERT_EQ(ref.type.value(), "MEMBER_OF");
    ASSERT(ref.is_relationship());
}

// =============================================================================
// Field Type Annotation Tests
// =============================================================================

TEST(parse_typed_fields) {
    std::string ison = R"(table.products
id:int name:string price:float active:bool
1 Widget 29.99 true)";

    auto doc = parse(ison);
    auto& products = doc["products"];

    ASSERT_EQ(products.field_info[0].type.value(), "int");
    ASSERT_EQ(products.field_info[1].type.value(), "string");
    ASSERT_EQ(products.field_info[2].type.value(), "float");
    ASSERT_EQ(products.field_info[3].type.value(), "bool");

    ASSERT_EQ(products.get_field_type("id").value(), "int");
    ASSERT_EQ(products.get_field_type("name").value(), "string");
}

TEST(parse_computed_field) {
    std::string ison = R"(table.cart
id quantity price total:computed
1 2 10.00 20.00)";

    auto doc = parse(ison);
    auto& cart = doc["cart"];

    ASSERT(cart.field_info[3].is_computed);
    auto computed = cart.get_computed_fields();
    ASSERT_EQ(computed.size(), 1);
    ASSERT_EQ(computed[0], "total");
}

// =============================================================================
// Escape Sequence Tests
// =============================================================================

TEST(parse_escape_sequences) {
    std::string ison = R"(table.test
content
"line1\nline2"
"tab\there"
"quote\"inside")";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT_EQ(as_string(test[0].at("content")), "line1\nline2");
    ASSERT_EQ(as_string(test[1].at("content")), "tab\there");
    ASSERT_EQ(as_string(test[2].at("content")), "quote\"inside");
}

// =============================================================================
// Comments Tests
// =============================================================================

TEST(parse_with_comments) {
    std::string ison = R"(# This is a comment
table.users
# Field definitions
id name
# First user
1 Alice
# Second user
2 Bob)";

    auto doc = parse(ison);
    auto& users = doc["users"];
    ASSERT_EQ(users.size(), 2);
}

// =============================================================================
// Summary Row Tests
// =============================================================================

TEST(parse_summary_row) {
    std::string ison = R"(table.sales
region amount
North 1000
South 2000
---
Total 3000)";

    auto doc = parse(ison);
    auto& sales = doc["sales"];

    ASSERT_EQ(sales.size(), 2);  // Only data rows, not summary
    ASSERT(sales.summary.has_value());
    ASSERT_EQ(sales.summary.value(), "Total 3000");
}

// =============================================================================
// Serialization Tests
// =============================================================================

TEST(serialize_roundtrip) {
    std::string original = R"(table.users
id name email
1 Alice alice@example.com
2 Bob bob@example.com)";

    auto doc = parse(original);
    std::string serialized = dumps(doc);
    auto doc2 = parse(serialized);

    ASSERT_EQ(doc2["users"].size(), 2);
    ASSERT_EQ(as_string(doc2["users"][0].at("name")), "Alice");
}

TEST(serialize_with_quotes) {
    auto doc = Document();
    Block block("table", "test");
    block.fields = {"name"};
    block.field_info.push_back(FieldInfo("name"));

    Row row;
    row["name"] = std::string("hello world");  // Should be quoted
    block.rows.push_back(row);

    doc.blocks.push_back(block);

    std::string serialized = dumps(doc);
    ASSERT(serialized.find("\"hello world\"") != std::string::npos);
}

// =============================================================================
// ISONL Tests
// =============================================================================

TEST(parse_isonl) {
    std::string isonl = R"(table.users|id name email|1 Alice alice@example.com
table.users|id name email|2 Bob bob@example.com)";

    auto doc = loads_isonl(isonl);
    ASSERT_EQ(doc.size(), 1);
    ASSERT_EQ(doc["users"].size(), 2);
}

TEST(serialize_isonl) {
    std::string ison = R"(table.users
id name
1 Alice
2 Bob)";

    auto doc = parse(ison);
    std::string isonl = dumps_isonl(doc);

    ASSERT(isonl.find("table.users|") != std::string::npos);
    ASSERT(isonl.find("|1 Alice") != std::string::npos);
}

TEST(ison_to_isonl_conversion) {
    std::string ison = R"(table.test
id value
1 hello
2 world)";

    std::string isonl = ison_to_isonl(ison);
    std::string back_to_ison = isonl_to_ison(isonl);

    auto doc1 = parse(ison);
    auto doc2 = parse(back_to_ison);

    ASSERT_EQ(doc1["test"].size(), doc2["test"].size());
}

TEST(isonl_escaping_integrity) {
    // Regression: delimiter/escape chars in values must survive a round-trip
    std::vector<std::string> adversarial = {
        "C:\\path\\",             // trailing backslash used to desync quote tracking
        "\\",
        "a\\",
        "ends with backslash \\",
        "pipe|inside",
        "quote \" inside",
        "mix \\\" of both",
        "line1\nline2",
        "tab\there",
        "cr\rhere",
        "crlf\r\nend",
        "123",
        "true",
        ":ref",
        "",
        "\\|",
        " leading and trailing ",
    };

    Document doc;
    Block block("table", "adversarial");
    block.fields = {"v"};
    for (size_t i = 0; i < adversarial.size(); ++i) {
        Row row;
        row["v"] = adversarial[i];
        block.rows.push_back(row);
    }
    doc.blocks.push_back(block);

    auto parsed = loads_isonl(dumps_isonl(doc));
    ASSERT_EQ(parsed.size(), 1);
    ASSERT_EQ(parsed.blocks[0].rows.size(), adversarial.size());
    for (size_t i = 0; i < adversarial.size(); ++i) {
        const Value& v = parsed.blocks[0].rows[i].at("v");
        ASSERT(is_string(v));
        ASSERT_EQ(as_string(v), adversarial[i]);
    }

    // Compound case: a quoted value ending in an escaped backslash followed by
    // a pipe-bearing value on the same line — the exact shape that desynced
    // quote tracking and corrupted section splitting
    std::vector<Row> compound_rows;
    {
        Row row;
        row["a"] = std::string("x \\");
        row["b"] = std::string("y|z");
        compound_rows.push_back(row);
    }
    {
        Row row;
        row["a"] = std::string("x\\");
        row["b"] = std::string("y|z");
        compound_rows.push_back(row);
    }

    Document doc2;
    Block block2("table", "compound");
    block2.fields = {"a", "b"};
    block2.rows = compound_rows;
    doc2.blocks.push_back(block2);

    auto parsed2 = loads_isonl(dumps_isonl(doc2));
    ASSERT_EQ(parsed2.blocks[0].rows.size(), compound_rows.size());
    for (size_t i = 0; i < compound_rows.size(); ++i) {
        const Value& a = parsed2.blocks[0].rows[i].at("a");
        const Value& b = parsed2.blocks[0].rows[i].at("b");
        ASSERT(is_string(a));
        ASSERT(is_string(b));
        ASSERT_EQ(as_string(a), as_string(compound_rows[i].at("a")));
        ASSERT_EQ(as_string(b), as_string(compound_rows[i].at("b")));
    }
}

TEST(isonl_roundtrip_property) {
    // Property test: random strings over a hostile alphabet must round-trip.
    // Deterministic LCG so failures are reproducible without <random>.
    const char* alphabet[] = {
        "a", "b", " ", "|", "\"", "\\", "\n", "\r", "\t",
        ".", ":", "#", "0", "1", "true", "null"
    };
    const int alphabet_size = static_cast<int>(sizeof(alphabet) / sizeof(alphabet[0]));

    uint64_t state = 20260713ULL;
    auto next_int = [&state](int lo, int hi) -> int {
        state = (state * 1103515245ULL + 12345ULL) % 2147483648ULL;
        return lo + static_cast<int>(state % static_cast<uint64_t>(hi - lo + 1));
    };

    for (int trial = 0; trial < 300; ++trial) {
        int num_fields = next_int(1, 4);
        std::vector<std::string> fields;
        for (int i = 0; i < num_fields; ++i) {
            fields.push_back("f" + std::to_string(i));
        }

        int num_rows = next_int(1, 3);
        std::vector<Row> rows;
        for (int r = 0; r < num_rows; ++r) {
            Row row;
            for (int f = 0; f < num_fields; ++f) {
                int len = next_int(0, 12);
                std::string value;
                for (int k = 0; k < len; ++k) {
                    value += alphabet[next_int(0, alphabet_size - 1)];
                }
                row[fields[f]] = value;
            }
            rows.push_back(row);
        }

        Document doc;
        Block block("table", "t");
        block.fields = fields;
        block.rows = rows;
        doc.blocks.push_back(block);

        std::string out = dumps_isonl(doc);
        auto parsed = loads_isonl(out);

        ASSERT_EQ(parsed.size(), 1);
        ASSERT_EQ(parsed.blocks[0].rows.size(), rows.size());
        for (size_t r = 0; r < rows.size(); ++r) {
            for (size_t f = 0; f < fields.size(); ++f) {
                const Value& got = parsed.blocks[0].rows[r].at(fields[f]);
                const std::string& expected = as_string(rows[r].at(fields[f]));
                if (!is_string(got) || as_string(got) != expected) {
                    throw std::runtime_error(
                        "trial " + std::to_string(trial) + " row " + std::to_string(r) +
                        " field " + fields[f] + ": round-trip mismatch, line: " + out);
                }
            }
        }
    }
}

TEST(isonl_envelope_validation) {
    // Envelope values that can't be serialized must be rejected, not corrupted
    auto make_doc = [](const std::string& kind, const std::string& name,
                       const std::vector<std::string>& fields) {
        Document doc;
        Block block(kind, name);
        block.fields = fields;
        Row row;
        for (size_t i = 0; i < fields.size(); ++i) {
            row[fields[i]] = 1;
        }
        block.rows.push_back(row);
        doc.blocks.push_back(block);
        return doc;
    };

    struct EnvelopeCase {
        std::string kind;
        std::string name;
        std::vector<std::string> fields;
    };
    std::vector<EnvelopeCase> bad_cases = {
        {"ta|ble", "t", {"id"}},
        {"ta ble", "t", {"id"}},
        {"t.able", "t", {"id"}},
        {"#table", "t", {"id"}},
        {"",       "t", {"id"}},
        {"table", "na|me",  {"id"}},
        {"table", "na\nme", {"id"}},
        {"table", "na me",  {"id"}},
        {"table", "",       {"id"}},
        {"table", "t", {"bad field"}},
        {"table", "t", {"bad|field"}},
        {"table", "t", {""}},
    };

    for (size_t i = 0; i < bad_cases.size(); ++i) {
        const EnvelopeCase& c = bad_cases[i];
        bool threw = false;
        try {
            dumps_isonl(make_doc(c.kind, c.name, c.fields));
        } catch (const ISONError&) {
            threw = true;
        }
        if (!threw) {
            throw std::runtime_error(
                "should have rejected envelope kind='" + c.kind +
                "' name='" + c.name + "'");
        }
    }

    // Dots in the block NAME are legal — the parser splits on the first dot
    auto parsed = loads_isonl(dumps_isonl(make_doc("table", "v1.2", {"id"})));
    ASSERT_EQ(parsed.blocks[0].kind, "table");
    ASSERT_EQ(parsed.blocks[0].name, "v1.2");
}

// =============================================================================
// Row Integrity Tests
// =============================================================================

TEST(extra_values_rejected) {
    // Regression: rows with more values than fields must error, not truncate
    bool threw = false;
    try {
        parse("table.t\na b\n1 2 3");
    } catch (const ISONSyntaxError& e) {
        threw = true;
        ASSERT(std::string(e.what()).find("3 values") != std::string::npos);
    }
    ASSERT(threw);

    // A quoted token is data, never a comment
    threw = false;
    try {
        parse("table.t\na b\n1 2 \"#not-a-comment\"");
    } catch (const ISONSyntaxError&) {
        threw = true;
    }
    ASSERT(threw);

    // ISONL
    threw = false;
    try {
        loads_isonl("table.t|a b|1 2 3");
    } catch (const ISONSyntaxError& e) {
        threw = true;
        ASSERT(std::string(e.what()).find("3 values") != std::string::npos);
    }
    ASSERT(threw);
}

TEST(inline_trailing_comment) {
    // An unquoted token starting with '#' begins an inline comment
    auto doc = parse("table.t\na b\n1 2 # note ignored");
    ASSERT_EQ(as_int(doc["t"][0].at("a")), 1);
    ASSERT_EQ(as_int(doc["t"][0].at("b")), 2);

    auto doc2 = loads_isonl("table.t|a b|1 2 # note ignored");
    ASSERT_EQ(as_int(doc2["t"][0].at("a")), 1);
    ASSERT_EQ(as_int(doc2["t"][0].at("b")), 2);

    // Comment mid-row: remaining fields are missing (null), not data
    auto doc3 = parse("table.t\na b\n1 #tag");
    ASSERT_EQ(as_int(doc3["t"][0].at("a")), 1);
    ASSERT(is_null(doc3["t"][0].at("b")));

    // Quoted tokens are always data, never comments
    auto doc4 = parse("table.t\na b\n1 \"#tag\"");
    ASSERT_EQ(as_int(doc4["t"][0].at("a")), 1);
    ASSERT_EQ(as_string(doc4["t"][0].at("b")), "#tag");

    // Serializer quotes leading-'#' strings so they round-trip as data
    Document out_doc;
    Block block("table", "t");
    block.fields = {"a"};
    Row row;
    row["a"] = std::string("#tag");
    block.rows.push_back(row);
    out_doc.blocks.push_back(block);
    auto roundtrip = parse(dumps(out_doc));
    ASSERT_EQ(as_string(roundtrip["t"][0].at("a")), "#tag");
}

TEST(ison_roundtrip_property) {
    // Explicit regression: header-shaped string values ('kind.name') must be
    // quoted by the serializer, or a single-field row line like 'a.true'
    // would be re-parsed as a NEW block header and split the block
    {
        Document doc;
        Block block("table", "t");
        block.fields = {"v"};
        Row r1;
        r1["v"] = std::string("a.true");
        Row r2;
        r2["v"] = std::string("object.config");
        block.rows.push_back(r1);
        block.rows.push_back(r2);
        doc.blocks.push_back(block);

        auto parsed = parse(dumps(doc));
        ASSERT_EQ(parsed.size(), 1);
        ASSERT_EQ(parsed.blocks[0].rows.size(), 2);
        ASSERT_EQ(as_string(parsed.blocks[0].rows[0].at("v")), "a.true");
        ASSERT_EQ(as_string(parsed.blocks[0].rows[1].at("v")), "object.config");
    }

    // Regular-format twin of isonl_roundtrip_property: random strings over a
    // hostile alphabet must round-trip through dumps/parse.
    // Deterministic LCG so failures are reproducible without <random>.
    const char* alphabet[] = {
        "a", "b", " ", "|", "\"", "\\", "\n", "\r", "\t",
        ".", ":", "#", "0", "1", "true", "null"
    };
    const int alphabet_size = static_cast<int>(sizeof(alphabet) / sizeof(alphabet[0]));

    uint64_t state = 20260713ULL;
    auto next_int = [&state](int lo, int hi) -> int {
        state = (state * 1103515245ULL + 12345ULL) % 2147483648ULL;
        return lo + static_cast<int>(state % static_cast<uint64_t>(hi - lo + 1));
    };

    for (int trial = 0; trial < 300; ++trial) {
        int num_fields = next_int(1, 4);
        std::vector<std::string> fields;
        for (int i = 0; i < num_fields; ++i) {
            fields.push_back("f" + std::to_string(i));
        }

        int num_rows = next_int(1, 3);
        std::vector<Row> rows;
        for (int r = 0; r < num_rows; ++r) {
            Row row;
            for (int f = 0; f < num_fields; ++f) {
                int len = next_int(0, 12);
                std::string value;
                for (int k = 0; k < len; ++k) {
                    value += alphabet[next_int(0, alphabet_size - 1)];
                }
                row[fields[f]] = value;
            }
            rows.push_back(row);
        }

        Document doc;
        Block block("table", "t");
        block.fields = fields;
        block.rows = rows;
        doc.blocks.push_back(block);

        std::string out = dumps(doc);
        auto parsed = parse(out);

        ASSERT_EQ(parsed.size(), 1);
        ASSERT_EQ(parsed.blocks[0].rows.size(), rows.size());
        for (size_t r = 0; r < rows.size(); ++r) {
            for (size_t f = 0; f < fields.size(); ++f) {
                const Value& got = parsed.blocks[0].rows[r].at(fields[f]);
                const std::string& expected = as_string(rows[r].at(fields[f]));
                if (!is_string(got) || as_string(got) != expected) {
                    throw std::runtime_error(
                        "trial " + std::to_string(trial) + " row " + std::to_string(r) +
                        " field " + fields[f] + ": round-trip mismatch, doc: " + out);
                }
            }
        }
    }
}

// =============================================================================
// JSON Conversion Tests
// =============================================================================

TEST(to_json) {
    std::string ison = R"(table.users
id name active
1 Alice true
2 Bob false)";

    auto doc = parse(ison);
    std::string json = doc.to_json();

    ASSERT(json.find("\"users\"") != std::string::npos);
    ASSERT(json.find("\"Alice\"") != std::string::npos);
    ASSERT(json.find("true") != std::string::npos);
}

TEST(to_json_escapes_strings_and_names) {
    // Quote, backslash, newline, tab and a raw control character in a value.
    Document doc = parse("table.t\nid s\n1 \"a\\\"b\"\n2 \"c\\\\d\"\n3 \"e\\nf\\tg\"\n");
    Value ctl(std::string("x\x01y"));
    doc.blocks[0].rows.push_back(Row());
    doc.blocks[0].rows.back()["id"] = Value(static_cast<int64_t>(4));
    doc.blocks[0].rows.back()["s"] = ctl;
    doc.blocks[0].name = "we\"ird";

    std::string json = doc.to_json();
    ASSERT(json.find("\"we\\\"ird\": [") != std::string::npos);
    ASSERT(json.find("\"s\": \"a\\\"b\"") != std::string::npos);
    ASSERT(json.find("\"s\": \"c\\\\d\"") != std::string::npos);
    ASSERT(json.find("\"s\": \"e\\nf\\tg\"") != std::string::npos);
    ASSERT(json.find("\"s\": \"x\\u0001y\"") != std::string::npos);
    // No raw newline or control character may survive inside a string.
    ASSERT(json.find('\x01') == std::string::npos);
}

// =============================================================================
// Reference Class Tests
// =============================================================================

TEST(reference_to_ison) {
    Reference simple("42");
    ASSERT_EQ(simple.to_ison(), ":42");

    Reference namespaced("101", "user");
    ASSERT_EQ(namespaced.to_ison(), ":user:101");

    Reference relationship("10", "MEMBER_OF");
    ASSERT_EQ(relationship.to_ison(), ":MEMBER_OF:10");
    ASSERT(relationship.is_relationship());
}

// =============================================================================
// Error Handling Tests
// =============================================================================

TEST(error_invalid_header) {
    std::string ison = R"(invalid_header
id name
1 Alice)";

    try {
        parse(ison);
        ASSERT(false);  // Should have thrown
    } catch (const ISONSyntaxError& e) {
        ASSERT(std::string(e.what()).find("Invalid block header") != std::string::npos);
    }
}

TEST(error_missing_fields) {
    std::string ison = R"(table.users)";  // No field definitions

    try {
        parse(ison);
        ASSERT(false);
    } catch (const ISONSyntaxError& e) {
        ASSERT(std::string(e.what()).find("missing field definitions") != std::string::npos);
    }
}

TEST(error_unterminated_string) {
    std::string ison = R"(table.test
name
"unterminated)";

    try {
        parse(ison);
        ASSERT(false);
    } catch (const ISONSyntaxError& e) {
        ASSERT(std::string(e.what()).find("Unterminated") != std::string::npos);
    }
}

// =============================================================================
// Edge Cases
// =============================================================================

TEST(empty_document) {
    std::string ison = "";
    auto doc = parse(ison);
    ASSERT_EQ(doc.size(), 0);
}

TEST(only_comments) {
    std::string ison = R"(# Comment 1
# Comment 2
# Comment 3)";
    auto doc = parse(ison);
    ASSERT_EQ(doc.size(), 0);
}

TEST(empty_table) {
    std::string ison = R"(table.empty
id name)";  // No data rows

    auto doc = parse(ison);
    auto& empty = doc["empty"];
    ASSERT_EQ(empty.size(), 0);
    ASSERT_EQ(empty.fields.size(), 2);
}

TEST(special_characters_in_values) {
    std::string ison = R"(table.test
content
"hello\tworld"
"line1\nline2"
"path\\to\\file")";

    auto doc = parse(ison);
    auto& test = doc["test"];

    ASSERT_EQ(as_string(test[0].at("content")), "hello\tworld");
    ASSERT_EQ(as_string(test[1].at("content")), "line1\nline2");
    ASSERT_EQ(as_string(test[2].at("content")), "path\\to\\file");
}

// =============================================================================
// Canonical Serialization Tests
// =============================================================================

TEST(canonical_blocks_sorted) {
    // Blocks should be sorted ordinal-string by kind.name
    Document doc;

    Block users("table", "users");
    users.fields.push_back("id");
    users.fields.push_back("name");
    Row row1;
    row1["id"] = Value(static_cast<int64_t>(2));
    row1["name"] = Value("Bob");
    users.rows.push_back(row1);
    doc.blocks.push_back(users);

    Block active_users("table", "active_users");
    active_users.fields.push_back("id");
    active_users.fields.push_back("name");
    Row row2;
    row2["id"] = Value(static_cast<int64_t>(1));
    row2["name"] = Value("Alice");
    active_users.rows.push_back(row2);
    doc.blocks.push_back(active_users);

    std::string canonical = dumps_canonical(doc);

    // Blocks should be in ordinal order: table.active_users < table.users
    size_t pos_active = canonical.find("table.active_users");
    size_t pos_users = canonical.find("table.users");
    ASSERT(pos_active != std::string::npos && pos_users != std::string::npos);
    ASSERT(pos_active < pos_users);
}

TEST(canonical_rows_sorted_by_key) {
    // Rows should be sorted ordinal-string by first column value
    Document doc;

    Block items("table", "items");
    items.fields.push_back("id");
    items.fields.push_back("name");

    Row row1;
    row1["id"] = Value("10");
    row1["name"] = Value("ten");
    items.rows.push_back(row1);

    Row row2;
    row2["id"] = Value("2");
    row2["name"] = Value("two");
    items.rows.push_back(row2);

    Row row3;
    row3["id"] = Value("1");
    row3["name"] = Value("one");
    items.rows.push_back(row3);

    doc.blocks.push_back(items);

    std::string canonical = dumps_canonical(doc);

    // Ordinal sort: "1" < "10" < "2" (strings compared ordinal)
    size_t pos_1 = canonical.find("\"1\"");
    size_t pos_10 = canonical.find("\"10\"");
    size_t pos_2 = canonical.find("\"2\"");
    ASSERT(pos_1 < pos_10 && pos_10 < pos_2);
}

TEST(canonical_null_keys_sort_last) {
    // Rows with null in the key column should sort to the end
    Document doc;

    Block items("table", "items");
    items.fields.push_back("id");
    items.fields.push_back("name");

    Row row1;
    row1["id"] = Value("2");
    row1["name"] = Value("two");
    items.rows.push_back(row1);

    Row row2;
    row2["id"] = Value(nullptr);
    row2["name"] = Value("orphan");
    items.rows.push_back(row2);

    Row row3;
    row3["id"] = Value("1");
    row3["name"] = Value("one");
    items.rows.push_back(row3);

    doc.blocks.push_back(items);

    std::string canonical = dumps_canonical(doc);

    // Rows with values come first, null keys last
    size_t pos_1 = canonical.find("\"1\"");
    size_t pos_2 = canonical.find("\"2\"");
    size_t pos_null = canonical.find("null orphan");
    ASSERT(pos_1 < pos_2 && pos_2 < pos_null);
}

TEST(canonical_no_alignment) {
    // Canonical output should use single space, no alignment padding
    Document doc;

    Block data("table", "data");
    data.fields.push_back("short");
    data.fields.push_back("very_long_name");
    Row row;
    row["short"] = Value("a");
    row["very_long_name"] = Value("b");
    data.rows.push_back(row);
    doc.blocks.push_back(data);

    std::string canonical = dumps_canonical(doc);

    // Should contain "a b" (single space), not "a  " (padding)
    ASSERT(canonical.find("a b") != std::string::npos);
    ASSERT(canonical.find("a  ") == std::string::npos);
}

TEST(canonical_golden_fixture) {
    /**
     * Golden fixture: a standard document serialized to canonical form.
     * This fixture is used for cross-implementation byte-identity verification.
     */
    Document doc;

    // Edges block (added second, should sort first alphabetically)
    Block edges("table", "edges");
    edges.fields.push_back("source");
    edges.fields.push_back("target");

    Row edge1;
    edge1["source"] = Value(std::make_shared<Reference>("2"));
    edge1["target"] = Value(std::make_shared<Reference>("1"));
    edges.rows.push_back(edge1);

    Row edge2;
    edge2["source"] = Value(std::make_shared<Reference>("1"));
    edge2["target"] = Value(std::make_shared<Reference>("3"));
    edges.rows.push_back(edge2);

    doc.blocks.push_back(edges);

    // Users block (added first, should sort second alphabetically)
    Block users("table", "users");
    users.fields.push_back("id");
    users.fields.push_back("name");
    users.fields.push_back("active");

    Row user1;
    user1["id"] = Value("2");
    user1["name"] = Value("Bob");
    user1["active"] = Value(true);
    users.rows.push_back(user1);

    Row user2;
    user2["id"] = Value("1");
    user2["name"] = Value("Alice");
    user2["active"] = Value(true);
    users.rows.push_back(user2);

    Row user3;
    user3["id"] = Value("3");
    user3["name"] = Value("Charlie");
    user3["active"] = Value(false);
    users.rows.push_back(user3);

    doc.blocks.push_back(users);

    std::string canonical = dumps_canonical(doc);

    // Expected output with blocks sorted (edges < users), fields sorted (id first, then alphabetical),
    // and rows sorted within each
    // For edges: source < target (alphabetical)
    // For users: id first, then active < name (alphabetical)
    std::string expected = R"(table.edges
source target
:1 :3
:2 :1

table.users
id active name
"1" true Alice
"2" true Bob
"3" false Charlie)";

    ASSERT_EQ(canonical, expected);
}

TEST(canonical_isonl_blocks_sorted) {
    // ISONL canonical should also sort blocks
    Document doc;

    Block zebras("table", "zebras");
    zebras.fields.push_back("id");
    Row row1;
    row1["id"] = Value("1");
    zebras.rows.push_back(row1);
    doc.blocks.push_back(zebras);

    Block aardvarks("table", "aardvarks");
    aardvarks.fields.push_back("id");
    Row row2;
    row2["id"] = Value("2");
    aardvarks.rows.push_back(row2);
    doc.blocks.push_back(aardvarks);

    std::string canonical_isonl = dumps_canonical_isonl(doc);

    // First line should be aardvarks (alphabetically first)
    ASSERT(canonical_isonl.find("table.aardvarks") != std::string::npos);
    ASSERT(canonical_isonl.find("table.zebras") != std::string::npos);
    size_t pos_a = canonical_isonl.find("table.aardvarks");
    size_t pos_z = canonical_isonl.find("table.zebras");
    ASSERT(pos_a < pos_z);
}

TEST(canonical_isonl_rows_sorted) {
    // ISONL canonical should sort rows by key
    Document doc;

    Block items("table", "items");
    items.fields.push_back("id");
    items.fields.push_back("val");

    Row row1;
    row1["id"] = Value("c");
    row1["val"] = Value("three");
    items.rows.push_back(row1);

    Row row2;
    row2["id"] = Value("a");
    row2["val"] = Value("one");
    items.rows.push_back(row2);

    Row row3;
    row3["id"] = Value("b");
    row3["val"] = Value("two");
    items.rows.push_back(row3);

    doc.blocks.push_back(items);

    std::string canonical_isonl = dumps_canonical_isonl(doc);

    // Should see a, b, c in order
    size_t pos_a = canonical_isonl.find("a one");
    size_t pos_b = canonical_isonl.find("b two");
    size_t pos_c = canonical_isonl.find("c three");
    ASSERT(pos_a < pos_b && pos_b < pos_c);
}

TEST(canonical_with_references) {
    // Canonical serialization should preserve references and sort rows
    Document doc;

    Block edges("table", "edges");
    edges.fields.push_back("source");
    edges.fields.push_back("target");

    Row row1;
    row1["source"] = Value(std::make_shared<Reference>("2"));
    row1["target"] = Value(std::make_shared<Reference>("b"));
    edges.rows.push_back(row1);

    Row row2;
    row2["source"] = Value(std::make_shared<Reference>("1"));
    row2["target"] = Value(std::make_shared<Reference>("a"));
    edges.rows.push_back(row2);

    doc.blocks.push_back(edges);

    std::string canonical = dumps_canonical(doc);

    // Rows should be sorted by first column: :1 < :2
    size_t pos_1 = canonical.find(":1 :a");
    size_t pos_2 = canonical.find(":2 :b");
    ASSERT(pos_1 != std::string::npos && pos_2 != std::string::npos);
    ASSERT(pos_1 < pos_2);
}

TEST(canonical_utf8_field_sorting) {
    /**
     * Critical test: UTF-8 byte comparison must use UNSIGNED char.
     *
     * Ａfield (U+FF21, fullwidth A): UTF-8 bytes 0xEF 0xBF 0xA1 (starts 0xEF)
     * 😀field (U+1F600, emoji):      UTF-8 bytes 0xF0 0x9F 0x98 0x80 (starts 0xF0)
     *
     * Correct order (unsigned):  Ａfield < 😀field (0xEF < 0xF0)
     * Wrong order (signed):      😀field < Ａfield (0xF0 > 0xEF, but as signed: -16 > -17)
     *
     * This test ensures we use unsigned char comparison to avoid the x86 signed trap.
     */
    Document doc;
    Block utf16_test("table", "utf16_divergence");

    // Add fields in reverse order to test sorting
    utf16_test.fields.push_back("😀field");   // U+1F600: 0xF0 9F 98 80
    utf16_test.fields.push_back("Ａfield");   // U+FF21:  0xEF BF A1
    utf16_test.fields.push_back("id");

    Row row1;
    row1["id"] = Value("1");
    row1["Ａfield"] = Value("fullwidth A");
    row1["😀field"] = Value("emoji");
    utf16_test.rows.push_back(row1);

    doc.blocks.push_back(utf16_test);

    std::string canonical = dumps_canonical(doc);

    // Field order after sorting should be: id, Ａfield (0xEF), 😀field (0xF0)
    // NOT: id, 😀field, Ａfield (which would be wrong if using signed char)
    std::string expected = R"(table.utf16_divergence
id Ａfield 😀field
"1" "fullwidth A" emoji)";

    ASSERT_EQ(canonical, expected);
}

// =============================================================================
// Main
// =============================================================================

// =============================================================================
// Unicode whitespace and summary-separator lookalikes
// =============================================================================
//
// Every reader trims each line with its language's Unicode-aware trim, so a
// value holding whitespace other than space and tab lost it at a line edge
// when written bare: "a\u3000" as the last cell read back as "a" in the other
// ports, and "\u00a0" alone read back as a blank line that ended the block.
// This reader trims only ASCII whitespace, so the bytes must match the other
// six rather than its own round trip alone.
//
// UTF-8 is spelled as byte escapes: the suite targets C++11 and MSVC, where a
// \u escape in a narrow literal goes through the system code page. A literal
// that follows a hex escape is split off so it is not read as more hex.

namespace ws {

typedef std::string (*Writer)(const Document&);
typedef Document (*Reader)(const std::string&);

std::string w_dumps(const Document& d) { return dumps(d); }
std::string w_dumps_aligned(const Document& d) { return dumps(d, true); }
std::string w_canonical(const Document& d) { return dumps_canonical(d); }
std::string w_isonl(const Document& d) { return dumps_isonl(d); }
std::string w_canonical_isonl(const Document& d) { return dumps_canonical_isonl(d); }
Document r_ison(const std::string& t) { return loads(t); }
Document r_isonl(const std::string& t) { return loads_isonl(t); }

struct Pair { const char* label; Writer write; Reader read; };

const Pair writers[] = {
    {"dumps", w_dumps, r_ison},
    {"dumps aligned", w_dumps_aligned, r_ison},
    {"dumps_canonical", w_canonical, r_ison},
    {"dumps_isonl", w_isonl, r_isonl},
    {"dumps_canonical_isonl", w_canonical_isonl, r_isonl},
};
const size_t writer_count = sizeof(writers) / sizeof(writers[0]);

Document doc_of(const std::string& name, const std::vector<std::string>& fields,
                const std::vector<Row>& rows) {
    Document doc;
    Block block("table", name);
    block.fields = fields;
    block.rows = rows;
    doc.blocks.push_back(block);
    return doc;
}

}  // namespace ws

TEST(unicode_whitespace_values_roundtrip) {
    const char* values[] = {
        "a\xC2\xA0",                 // U+00A0
        "\xE3\x80\x80",              // U+3000
        "x\xE2\x80\xA8" "y",         // U+2028
        "\x0B",
        "\xC2\x85" "z",              // U+0085
        "\x0C",
        "\xE2\x80\xA9",              // U+2029
        "\xE1\x9A\x80",              // U+1680
        "\xEF\xBB\xBF",              // U+FEFF
        "\x1C",
        "a\xE2\x80\xAF",             // U+202F
        "\xE2\x81\x9F" "b",          // U+205F
    };
    for (size_t vi = 0; vi < sizeof(values) / sizeof(values[0]); ++vi) {
        std::string v = values[vi];
        std::vector<std::vector<std::string> > layouts;
        layouts.push_back(std::vector<std::string>{"v", "w"});
        layouts.push_back(std::vector<std::string>{"w", "v"});
        layouts.push_back(std::vector<std::string>{"v"});
        for (size_t li = 0; li < layouts.size(); ++li) {
            Row row;
            for (size_t f = 0; f < layouts[li].size(); ++f) {
                row[layouts[li][f]] = layouts[li][f] == "v" ? v : std::string("x");
            }
            Document doc = ws::doc_of("t", layouts[li], std::vector<Row>{row});
            for (size_t wi = 0; wi < ws::writer_count; ++wi) {
                std::string out = ws::writers[wi].write(doc);
                Document back = ws::writers[wi].read(out);
                if (back.blocks.size() != 1 || back.blocks[0].rows.size() != 1) {
                    throw std::runtime_error(std::string(ws::writers[wi].label) +
                        ": wrong shape after " + out);
                }
                for (size_t f = 0; f < layouts[li].size(); ++f) {
                    const std::string& field = layouts[li][f];
                    if (as_string(back.blocks[0].rows[0].at(field)) != as_string(row.at(field))) {
                        throw std::runtime_error(std::string(ws::writers[wi].label) +
                            ": value altered by " + out);
                    }
                }
            }
            // The other six readers trim Unicode whitespace, so the bytes
            // themselves must quote it, whatever this reader does.
            std::string out = dumps(doc);
            std::string line = out.substr(out.rfind('\n') + 1);
            ASSERT(line.find('"') != std::string::npos);
        }
    }
}

TEST(summary_separator_lookalike_roundtrip) {
    // A one-column row holding "---" was written bare and read back as the
    // summary separator. This reader takes any line starting with "---" as the
    // separator, so "----" and "---x" were lost the same way.
    const char* cells[] = {"a", "---", "b", "----", "---x"};
    std::vector<Row> rows;
    std::vector<std::string> want;
    for (size_t i = 0; i < 5; ++i) {
        Row r;
        r["v"] = std::string(cells[i]);
        rows.push_back(r);
        want.push_back(cells[i]);
    }
    std::sort(want.begin(), want.end());
    Document doc = ws::doc_of("t", std::vector<std::string>{"v"}, rows);
    for (size_t wi = 0; wi < ws::writer_count; ++wi) {
        std::string out = ws::writers[wi].write(doc);
        Document back = ws::writers[wi].read(out);
        std::vector<std::string> got;
        for (size_t i = 0; i < back.blocks[0].rows.size(); ++i) {
            got.push_back(as_string(back.blocks[0].rows[i].at("v")));
        }
        std::sort(got.begin(), got.end());
        if (got != want || back.blocks[0].summary.has_value()) {
            throw std::runtime_error(std::string(ws::writers[wi].label) + ": rows lost by " + out);
        }
    }
}

TEST(unicode_whitespace_names_rejected) {
    // A header is trimmed like a row, so a field named "t\u3000" written last
    // read back as "t" in the other ports.
    std::vector<Document> docs;
    {
        Row r; r["t\xE3\x80\x80"] = static_cast<int64_t>(1);
        docs.push_back(ws::doc_of("t", std::vector<std::string>{"t\xE3\x80\x80"}, std::vector<Row>{r}));
    }
    {
        Row r; r["a\xC2\xA0" "b"] = static_cast<int64_t>(1);
        docs.push_back(ws::doc_of("t", std::vector<std::string>{"a\xC2\xA0" "b"}, std::vector<Row>{r}));
    }
    {
        Row r; r["id"] = static_cast<int64_t>(1);
        docs.push_back(ws::doc_of("t\xC2\xA0", std::vector<std::string>{"id"}, std::vector<Row>{r}));
    }
    for (size_t di = 0; di < docs.size(); ++di) {
        for (size_t wi = 0; wi < ws::writer_count; ++wi) {
            bool threw = false;
            try {
                ws::writers[wi].write(docs[di]);
            } catch (const ISONNameError&) {
                threw = true;
            }
            if (!threw) {
                throw std::runtime_error(std::string(ws::writers[wi].label) +
                    " accepted a name holding Unicode whitespace");
            }
        }
    }
}


namespace ws {

// The reference sits in the last column, where a reader's line trim would
// reach it.
Document ref_doc(const std::shared_ptr<Reference>& ref) {
    Row row;
    row["id"] = static_cast<int64_t>(1);
    row["ref"] = Value(ref);
    return doc_of("t", std::vector<std::string>{"id", "ref"}, std::vector<Row>{row});
}

}  // namespace ws

TEST(reference_edge_whitespace_rejected) {
    // A reference is written bare, so whitespace at its end is trimmed away
    // when it lands last on the line: :a\u3000 read back as :a. Every part's
    // edges are refused, for one simple rule.
    std::vector<std::shared_ptr<Reference> > refs;
    refs.push_back(std::make_shared<Reference>("a\xE3\x80\x80"));                 // U+3000
    refs.push_back(std::make_shared<Reference>("\xC2\xA0" "a"));                  // U+00A0
    refs.push_back(std::make_shared<Reference>("a", "p\xC2\xA0"));                // type, trailing
    refs.push_back(std::make_shared<Reference>("a", "\xE2\x80\xA8" "p"));         // type, U+2028
    refs.push_back(std::make_shared<Reference>("a\xEF\xBB\xBF"));                 // U+FEFF
    for (size_t ri = 0; ri < refs.size(); ++ri) {
        for (size_t wi = 0; wi < ws::writer_count; ++wi) {
            bool threw = false;
            try {
                ws::writers[wi].write(ws::ref_doc(refs[ri]));
            } catch (const ISONNameError& e) {
                threw = std::string(e.what()).compare(0, 10, "reference ") == 0;
            }
            if (!threw) {
                throw std::runtime_error(std::string(ws::writers[wi].label) +
                    " accepted " + refs[ri]->to_ison());
            }
        }
    }
}

TEST(reference_internal_whitespace_roundtrips) {
    std::vector<std::shared_ptr<Reference> > refs;
    refs.push_back(std::make_shared<Reference>("a\xC2\xA0" "b"));
    refs.push_back(std::make_shared<Reference>("x", "p\xE3\x80\x80" "q"));
    for (size_t ri = 0; ri < refs.size(); ++ri) {
        for (size_t wi = 0; wi < ws::writer_count; ++wi) {
            std::string out = ws::writers[wi].write(ws::ref_doc(refs[ri]));
            Document back = ws::writers[wi].read(out);
            std::shared_ptr<Reference> got = back.blocks[0].rows[0].at("ref").as_reference_ptr();
            if (!got || got->to_ison() != refs[ri]->to_ison()) {
                throw std::runtime_error(std::string(ws::writers[wi].label) + ": altered by " + out);
            }
        }
    }
}

// =============================================================================
// Numbers: plain-decimal floats, exact big integers, Unicode digits
// =============================================================================

// Floats are written as the shortest digits that round-trip, expanded to plain
// decimal: never an exponent, never fewer digits than the value needs.
TEST(float_plain_decimal_format) {
    struct Case { double value; const char* expected; };
    const Case cases[] = {
        {1e21, "1000000000000000000000.0"},
        {1e20, "100000000000000000000.0"},
        {8.95e-14, "0.0000000000000895"},
        {1e-7, "0.0000001"},
        {0.000001, "0.000001"},
        {-2.5e-6, "-0.0000025"},
        {0.1, "0.1"},
        {0.30000000000000004, "0.30000000000000004"},
        {3.141592653589793, "3.141592653589793"},
        {123456789.123456789, "123456789.12345679"},
        {1.0, "1.0"},
        {-1.0, "-1.0"},
        {100.0, "100.0"},
        {0.0, "0.0"},
        {-0.0, "-0.0"},
        {2.5, "2.5"},
        {-2.5, "-2.5"},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        std::string got = detail::format_double(cases[i].value);
        if (got != cases[i].expected) {
            throw std::runtime_error("format_double gave " + got + ", expected " +
                                     cases[i].expected);
        }
    }
    ASSERT_EQ(detail::format_double(1.5e300), "15" + std::string(299, '0') + ".0");
    ASSERT_EQ(detail::format_double(1.7976931348623157e308),
              "17976931348623157" + std::string(292, '0') + ".0");
    ASSERT_EQ(detail::format_double(5e-324), "0." + std::string(323, '0') + "5");
    ASSERT_EQ(detail::format_double(INFINITY), "inf");
    ASSERT_EQ(detail::format_double(-INFINITY), "-inf");
    ASSERT_EQ(detail::format_double(std::nan("")), "nan");
}

// The old rendering used the stream default of 6 significant digits, so
// 3.14159265358979 was silently written as 3.14159.
TEST(float_no_precision_loss) {
    Document doc = parse("table.t\nid v\n1 3.14159265358979\n2 0.1234567890123\n3 12345678.9\n");
    std::string out = dumps(doc);
    ASSERT(out.find("1 3.14159265358979") != std::string::npos);
    ASSERT(out.find("2 0.1234567890123") != std::string::npos);
    ASSERT(out.find("3 12345678.9") != std::string::npos);

    // Every double survives write -> read bit for bit.
    const double samples[] = {3.14159265358979, 1.0 / 3.0, 2.0 / 3.0, 1e-300, 1e300,
                              123456.789012345678, 4.9e-324, 1.7976931348623157e308,
                              0.1 + 0.2, 1e22, 1e23};
    for (size_t i = 0; i < sizeof(samples) / sizeof(samples[0]); ++i) {
        Document d = parse("table.t\nid v\n1 0.5\n");
        d.blocks[0].rows[0]["v"] = Value(samples[i]);
        Document back = parse(dumps(d));
        double got = back.blocks[0].rows[0].at("v").as_float();
        if (got != samples[i]) {
            throw std::runtime_error("round trip altered " + detail::format_double(samples[i]));
        }
    }
}

// An exponent token is a string for every reader, so it stays one, quoted.
TEST(float_exponent_token_stays_string) {
    Document doc = parse("table.t\nid v\n1 1e21\n");
    ASSERT(doc.blocks[0].rows[0].at("v").is_string());
    ASSERT(dumps(doc).find("1 \"1e21\"") != std::string::npos);
}

// The decimal point must be '.' whatever the C locale says. Passes without
// exercising anything where no comma-decimal locale is installed.
TEST(float_locale_independent) {
    const char* cur = std::setlocale(LC_NUMERIC, NULL);
    std::string saved = cur ? cur : "C";
    const char* names[] = {"de_DE.UTF-8", "de_DE", "German_Germany.1252", "de-DE", "fr_FR.UTF-8"};
    bool switched = false;
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]) && !switched; ++i) {
        switched = std::setlocale(LC_NUMERIC, names[i]) != NULL;
    }
    std::string out, back_out;
    bool parsed_ok = false;
    try {
        out = detail::format_double(0.30000000000000004);
        Document doc = parse("table.t\nid v\n1 0.30000000000000004\n");
        back_out = dumps(doc);
        parsed_ok = doc.blocks[0].rows[0].at("v").as_float() == 0.30000000000000004;
    } catch (...) {
        std::setlocale(LC_NUMERIC, saved.c_str());
        throw;
    }
    std::setlocale(LC_NUMERIC, saved.c_str());
    ASSERT_EQ(out, "0.30000000000000004");
    ASSERT(parsed_ok);
    ASSERT(back_out.find("1 0.30000000000000004") != std::string::npos);
}

TEST(big_integer_exact) {
    Document doc = parse(
        "table.p\nid n\n"
        "9223372036854775807 -9223372036854775808\n"
        "9223372036854775808 -9223372036854775809\n"
        "1234567890123456789012345 -1234567890123456789012345\n"
        "000123456789012345678901234 12345678901234567890123456789012345678\n"
        "00000000000000000000000012 -0000000000000000000000000\n");
    const std::vector<Row>& rows = doc.blocks[0].rows;

    // Inside int64 stays the existing Int, unchanged.
    ASSERT(rows[0].at("id").is_int());
    ASSERT_EQ(rows[0].at("id").as_int(), INT64_MAX);
    ASSERT(rows[0].at("n").is_int());
    ASSERT(rows[4].at("id").is_int());
    ASSERT_EQ(rows[4].at("id").as_int(), 12);
    ASSERT(rows[4].at("n").is_int());
    ASSERT_EQ(rows[4].at("n").as_int(), 0);

    // Outside it is an exact BigInt, as its normalized digits.
    ASSERT(rows[1].at("id").is_big_int());
    ASSERT(!rows[1].at("id").is_int());
    ASSERT(rows[1].at("id").type() == ValueType::BigInt);
    ASSERT_EQ(rows[1].at("id").as_big_int(), "9223372036854775808");
    ASSERT_EQ(rows[1].at("n").as_big_int(), "-9223372036854775809");
    ASSERT_EQ(rows[2].at("id").as_big_int(), "1234567890123456789012345");
    ASSERT_EQ(rows[2].at("n").as_big_int(), "-1234567890123456789012345");
    ASSERT_EQ(rows[3].at("id").as_big_int(), "123456789012345678901234");
    ASSERT_EQ(rows[3].at("n").as_big_int(), "12345678901234567890123456789012345678");

    // Wrong accessor throws, as for every other type.
    bool threw = false;
    try { rows[1].at("id").as_int(); } catch (const std::runtime_error&) { threw = true; }
    ASSERT(threw);
    threw = false;
    try { rows[0].at("id").as_big_int(); } catch (const std::runtime_error&) { threw = true; }
    ASSERT(threw);
}

TEST(big_integer_serializes_exactly) {
    Document doc = parse(
        "table.p\nid n\n"
        "000123456789012345678901234 -9223372036854775809\n"
        "12 7\n");
    std::string ison = dumps(doc);
    ASSERT(ison.find("123456789012345678901234 -9223372036854775809") != std::string::npos);
    ASSERT(ison.find("0001") == std::string::npos);

    std::string isonl = dumps_isonl(doc);
    ASSERT(isonl.find("|123456789012345678901234 -9223372036854775809") != std::string::npos);

    // Canonical sort key is the digit string, as for Int.
    std::string canon = dumps_canonical(doc);
    ASSERT(canon.find("12 7\n123456789012345678901234 -9223372036854775809") != std::string::npos);
    std::string canon_isonl = dumps_canonical_isonl(doc);
    ASSERT(canon_isonl.find("|12 7\n") != std::string::npos);

    // Round trip keeps the type and the digits in every serializer.
    Document back = loads(canon);
    ASSERT(back.blocks[0].rows[1].at("n").is_big_int());
    ASSERT_EQ(back.blocks[0].rows[1].at("n").as_big_int(), "-9223372036854775809");
    Document back_isonl = loads_isonl(isonl);
    ASSERT_EQ(back_isonl.blocks[0].rows[0].at("id").as_big_int(), "123456789012345678901234");

    std::string json = doc.to_json();
    ASSERT(json.find("\"id\": 123456789012345678901234,") != std::string::npos);
    ASSERT(json.find("\"n\": -9223372036854775809\n") != std::string::npos);
}

TEST(big_integer_reference_stays_reference_text) {
    Document doc = parse("table.p\nid r\n1 :1234567890123456789012345\n2 :user:1234567890123456789012345\n");
    const std::vector<Row>& rows = doc.blocks[0].rows;
    ASSERT(rows[0].at("r").is_reference());
    ASSERT_EQ(rows[0].at("r").as_reference_ptr()->id, "1234567890123456789012345");
    ASSERT(dumps(doc).find(":user:1234567890123456789012345") != std::string::npos);
}

TEST(big_integer_from_integer_string) {
    ASSERT(Value::from_integer_string("0012").is_int());
    ASSERT_EQ(Value::from_integer_string("-0").as_int(), 0);
    ASSERT_EQ(Value::from_integer_string("9223372036854775807").as_int(), INT64_MAX);
    ASSERT(Value::from_integer_string("9223372036854775808").is_big_int());
    ASSERT_EQ(Value::from_integer_string("-9223372036854775808").as_int(), INT64_MIN);
    ASSERT_EQ(Value::from_integer_string("-00000000000000000000009223372036854775809").as_big_int(),
              "-9223372036854775809");
    const char* bad[] = {"", "-", "+1", "1.5", "1e5", "12a", " 1"};
    for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); ++i) {
        bool threw = false;
        try { Value::from_integer_string(bad[i]); } catch (const ISONError&) { threw = true; }
        if (!threw) throw std::runtime_error(std::string("accepted ") + bad[i]);
    }
}

// Python's float() accepts every Unicode decimal digit (category Nd), so a
// string made of them is quoted; other numerics (U+066B, superscripts,
// fractions) are not digits and stay bare.
TEST(number_lookalike_unicode_digits) {
    ASSERT(detail::looks_like_number("\xD9\xA3\xD9\xA4"));                 // Arabic-Indic
    ASSERT(detail::looks_like_number("\xF0\x9D\x9F\x8F\xF0\x9D\x9F\x90")); // math bold, astral
    ASSERT(detail::looks_like_number("\xDB\xB1.\xDB\xB5"));                // extended Arabic-Indic
    ASSERT(detail::looks_like_number("\xE0\xA5\xA7_\xE0\xA5\xA8"));        // Devanagari with _
    ASSERT(detail::looks_like_number("-\xD9\xA3\xD9\xA4"));
    ASSERT(detail::looks_like_number("1e\xD9\xA5"));                       // exponent digits
    ASSERT(detail::looks_like_number("\xEF\xBC\x91\xEF\xBC\x92"));         // fullwidth
    ASSERT(detail::looks_like_number("1\xD9\xA3"));                        // mixed scripts
    ASSERT(detail::looks_like_number(".\xD9\xA3"));
    ASSERT(!detail::looks_like_number("1\xD9\xAB" "5"));                   // U+066B separator
    ASSERT(!detail::looks_like_number("\xC2\xB2"));                        // superscript two
    ASSERT(!detail::looks_like_number("\xC2\xBD"));                        // one half
    ASSERT(!detail::looks_like_number("\xD9\xA3_"));                       // trailing _
    ASSERT(!detail::looks_like_number("_\xD9\xA3"));
    ASSERT(!detail::looks_like_number("\xD9\xA3__\xD9\xA4"));
    ASSERT(!detail::looks_like_number("1e"));
    ASSERT(!detail::looks_like_number("\xC0\xB1"));                        // overlong '1'
    ASSERT(!detail::looks_like_number("\xE2\x82\x81"));                    // subscript one
    ASSERT(detail::looks_like_number("1_000"));                            // ASCII unchanged
    ASSERT(!detail::looks_like_number("0x1F"));

    // Written quoted by all four serializers, and read back as a string.
    Document doc = parse("table.t\nid s\n1 \"\xD9\xA3\xD9\xA4\"\n2 \"\xC2\xBD\"\n");
    std::string out = dumps(doc);
    ASSERT(out.find("1 \"\xD9\xA3\xD9\xA4\"") != std::string::npos);
    ASSERT(out.find("2 \xC2\xBD") != std::string::npos);
    ASSERT(dumps_isonl(doc).find("|1 \"\xD9\xA3\xD9\xA4\"") != std::string::npos);
    ASSERT(dumps_canonical(doc).find("1 \"\xD9\xA3\xD9\xA4\"") != std::string::npos);
    ASSERT(dumps_canonical_isonl(doc).find("|1 \"\xD9\xA3\xD9\xA4\"") != std::string::npos);
    Document back = parse(out);
    ASSERT(back.blocks[0].rows[0].at("s").is_string());
}

int main() {
    std::cout << "=== ISON C++ Parser Tests ===" << std::endl;
    std::cout << "Version: " << ison::VERSION << std::endl;
    std::cout << std::endl;

    // Basic parsing
    RUN_TEST(parse_simple_table);
    RUN_TEST(parse_object_block);
    RUN_TEST(parse_multiple_blocks);

    // Type inference
    RUN_TEST(type_inference_integer);
    RUN_TEST(type_inference_float);
    RUN_TEST(type_inference_boolean);
    RUN_TEST(type_inference_null);
    RUN_TEST(type_inference_string);

    // References
    RUN_TEST(parse_simple_reference);
    RUN_TEST(parse_namespaced_reference);
    RUN_TEST(parse_relationship_reference);

    // Field types
    RUN_TEST(parse_typed_fields);
    RUN_TEST(parse_computed_field);

    // Escape sequences
    RUN_TEST(parse_escape_sequences);

    // Comments
    RUN_TEST(parse_with_comments);

    // Summary
    RUN_TEST(parse_summary_row);

    // Serialization
    RUN_TEST(serialize_roundtrip);
    RUN_TEST(serialize_with_quotes);

    // ISONL
    RUN_TEST(parse_isonl);
    RUN_TEST(serialize_isonl);
    RUN_TEST(ison_to_isonl_conversion);
    RUN_TEST(isonl_escaping_integrity);
    RUN_TEST(isonl_roundtrip_property);
    RUN_TEST(isonl_envelope_validation);

    // Row integrity
    RUN_TEST(extra_values_rejected);
    RUN_TEST(inline_trailing_comment);
    RUN_TEST(ison_roundtrip_property);
    RUN_TEST(unicode_whitespace_values_roundtrip);
    RUN_TEST(summary_separator_lookalike_roundtrip);
    RUN_TEST(unicode_whitespace_names_rejected);
    RUN_TEST(reference_edge_whitespace_rejected);
    RUN_TEST(reference_internal_whitespace_roundtrips);

    // Numbers
    RUN_TEST(float_plain_decimal_format);
    RUN_TEST(float_no_precision_loss);
    RUN_TEST(float_exponent_token_stays_string);
    RUN_TEST(float_locale_independent);
    RUN_TEST(big_integer_exact);
    RUN_TEST(big_integer_serializes_exactly);
    RUN_TEST(big_integer_reference_stays_reference_text);
    RUN_TEST(big_integer_from_integer_string);
    RUN_TEST(number_lookalike_unicode_digits);

    // JSON
    RUN_TEST(to_json);
    RUN_TEST(to_json_escapes_strings_and_names);

    // Reference class
    RUN_TEST(reference_to_ison);

    // Error handling
    RUN_TEST(error_invalid_header);
    RUN_TEST(error_missing_fields);
    RUN_TEST(error_unterminated_string);

    // Edge cases
    RUN_TEST(empty_document);
    RUN_TEST(only_comments);
    RUN_TEST(empty_table);
    RUN_TEST(special_characters_in_values);

    // Canonical serialization
    RUN_TEST(canonical_blocks_sorted);
    RUN_TEST(canonical_rows_sorted_by_key);
    RUN_TEST(canonical_null_keys_sort_last);
    RUN_TEST(canonical_no_alignment);
    RUN_TEST(canonical_golden_fixture);
    RUN_TEST(canonical_utf8_field_sorting);
    RUN_TEST(canonical_isonl_blocks_sorted);
    RUN_TEST(canonical_isonl_rows_sorted);
    RUN_TEST(canonical_with_references);

    std::cout << std::endl;
    std::cout << "=== Results ===" << std::endl;
    std::cout << "Passed: " << tests_passed << std::endl;
    std::cout << "Failed: " << tests_failed << std::endl;

    return tests_failed > 0 ? 1 : 0;
}
