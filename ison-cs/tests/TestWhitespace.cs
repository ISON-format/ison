using System;
using System.Collections.Generic;
using System.Linq;
using IsonParser;
using Xunit;

namespace IsonParser.Tests
{
    /// <summary>
    /// String values a reader would alter if they were written bare, and names
    /// that cannot be written at all.
    /// </summary>
    /// <remarks>
    /// Every reader trims each line with its language's Unicode-aware trim. A
    /// value holding whitespace other than space and tab was written bare, so
    /// at a line edge that whitespace was lost: "a\u3000" as the last cell read
    /// back as "a", and "\u00a0" alone read back as a blank line, ending the
    /// block. A one-column row holding "---" was written bare and read back as
    /// the summary separator.
    /// </remarks>
    public class TestWhitespace
    {
        // Every writer, paired with the reader for its format.
        private static readonly (string Label, Func<Document, string> Write, Func<string, Document> Read)[] Writers =
        {
            ("Dumps", d => Ison.Dumps(d), Ison.Loads),
            ("Dumps aligned", d => Ison.Dumps(d, alignColumns: true), Ison.Loads),
            ("DumpsCanonical", Ison.DumpsCanonical, Ison.Loads),
            ("DumpsIsonl", Ison.DumpsIsonl, Ison.LoadsIsonl),
            ("DumpsCanonicalIsonl", Ison.DumpsCanonicalIsonl, Ison.LoadsIsonl),
        };

        public static IEnumerable<object[]> Values() => new[]
        {
            "a\u00a0", "\u3000", "x\u2028y", "\u000b", "\u0085z", "\u000c", "\u2029",
            "\u1680", "\ufeff", "\u001c", "a\u202f", "\u205fb",
        }.Select(v => new object[] { v });

        private static Document Doc(string name, string[] fields, params Dictionary<string, object?>[] rows)
        {
            var block = new Block("table", name);
            block.Fields.AddRange(fields);
            block.Rows.AddRange(rows);
            var doc = new Document();
            doc.Blocks.Add(block);
            return doc;
        }

        [Theory]
        [MemberData(nameof(Values))]
        public void UnicodeWhitespaceValueRoundTrips(string value)
        {
            var layouts = new (string[] Fields, Dictionary<string, object?> Row)[]
            {
                (new[] { "v", "w" }, new Dictionary<string, object?> { ["v"] = value, ["w"] = "x" }),
                (new[] { "w", "v" }, new Dictionary<string, object?> { ["w"] = "x", ["v"] = value }),
                (new[] { "v" }, new Dictionary<string, object?> { ["v"] = value }),
            };
            foreach (var (fields, row) in layouts)
            {
                foreach (var (label, write, read) in Writers)
                {
                    string output = write(Doc("t", fields, row));
                    var back = read(output);
                    Assert.True(back.Blocks.Count == 1, $"{label}: {output}");
                    Assert.True(back.Blocks[0].Rows.Count == 1, $"{label}: {output}");
                    foreach (string f in fields)
                    {
                        Assert.Equal(row[f], back.Blocks[0].Rows[0][f]);
                    }
                }
            }
        }

        [Fact]
        public void SummarySeparatorLookalikesStayRows()
        {
            string[] cells = { "a", "---", "b", "----", "---x" };
            var doc = Doc("t", new[] { "v" },
                cells.Select(c => new Dictionary<string, object?> { ["v"] = c }).ToArray());
            foreach (var (label, write, read) in Writers)
            {
                string output = write(doc);
                var back = read(output);
                var got = back.Blocks[0].Rows.Select(r => (string)r["v"]!).OrderBy(s => s, StringComparer.Ordinal);
                Assert.Equal(cells.OrderBy(s => s, StringComparer.Ordinal), got);
                Assert.Null(back.Blocks[0].Summary);
            }
        }

        [Theory]
        [InlineData("t", "t\u3000")]
        [InlineData("t", "a\u00a0b")]
        [InlineData("t\u00a0", "id")]
        public void UnicodeWhitespaceNameIsRejected(string blockName, string field)
        {
            var doc = Doc(blockName, new[] { field }, new Dictionary<string, object?> { [field] = 1L });
            foreach (var (label, write, _) in Writers)
            {
                Assert.Throws<IsonNameException>(() => write(doc));
            }
        }

        private static Document RefDoc(Reference reference) =>
            // The reference sits in the last column, where a reader's line
            // trim would reach it.
            Doc("t", new[] { "id", "ref" },
                new Dictionary<string, object?> { ["id"] = 1L, ["ref"] = reference });

        // A reference is written bare, so whitespace at its end is trimmed
        // away when it lands last on the line: :a\u3000 read back as :a. Every
        // part's edges are refused, for one simple rule.
        [Theory]
        [InlineData("a\u3000", null)]
        [InlineData("\u00a0a", null)]
        [InlineData("a", "p\u00a0")]
        [InlineData("a", "\u2028p")]
        [InlineData("a\ufeff", null)]
        public void ReferenceEdgeWhitespaceIsRejected(string id, string? type)
        {
            foreach (var (label, write, _) in Writers)
            {
                var ex = Assert.Throws<IsonNameException>(() => write(RefDoc(new Reference(id, type))));
                Assert.StartsWith("reference ", ex.Message);
            }
        }

        [Theory]
        [InlineData("a\u00a0b", null)]
        [InlineData("x", "p\u3000q")]
        public void ReferenceInternalWhitespaceRoundTrips(string id, string? type)
        {
            foreach (var (label, write, read) in Writers)
            {
                string output = write(RefDoc(new Reference(id, type)));
                var back = Assert.IsType<Reference>(read(output).Blocks[0].Rows[0]["ref"]);
                Assert.Equal(id, back.Id);
                Assert.Equal(type, back.Type);
            }
        }
    }
}
