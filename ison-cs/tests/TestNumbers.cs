using System.Collections.Generic;
using System.Numerics;
using IsonParser;
using Xunit;

namespace IsonParser.Tests
{
    /// <summary>
    /// Plain-decimal floats, exact integers beyond Int64, and number-lookalike
    /// quoting by Unicode scalar. The shared parity corpus covers the same
    /// ground byte-for-byte; these pin each behaviour on its own.
    /// </summary>
    public class TestNumbers
    {
        private static Document OneCell(object? value)
        {
            var doc = new Document();
            var block = new Block("table", "t");
            block.Fields.Add("v");
            block.Rows.Add(new Dictionary<string, object?> { ["v"] = value });
            doc.Blocks.Add(block);
            return doc;
        }

        private static string Fmt(double d) => Cell(Ison.Dumps(OneCell(d)));

        private static bool Quoted(string s) => Cell(Ison.Dumps(OneCell(s))).StartsWith("\"");

        private static string Cell(string dumped) => dumped.Split('\n')[2];

        // ---- plain decimal floats -------------------------------------------------

        [Theory]
        [InlineData(1e21, "1000000000000000000000.0")]
        [InlineData(1e20, "100000000000000000000.0")]
        [InlineData(8.95e-14, "0.0000000000000895")]
        [InlineData(1e-7, "0.0000001")]
        [InlineData(2.5e-6, "0.0000025")]
        [InlineData(-2.5e-6, "-0.0000025")]
        [InlineData(1.5, "1.5")]
        [InlineData(100.0, "100.0")]
        [InlineData(-0.0, "-0.0")]
        [InlineData(0.0, "0.0")]
        [InlineData(0.30000000000000004, "0.30000000000000004")]
        [InlineData(123456789.123456789, "123456789.12345679")]
        [InlineData(3.141592653589793, "3.141592653589793")]
        [InlineData(1e16, "10000000000000000.0")]
        public void FormatDoubleIsPlainDecimal(double value, string expected)
        {
            Assert.Equal(expected, Fmt(value));
        }

        [Fact]
        public void FormatDoubleExpandsMaxValue()
        {
            string s = Fmt(double.MaxValue);
            Assert.StartsWith("17976931348623157", s);
            Assert.EndsWith(".0", s);
            Assert.DoesNotContain("e", s);
            Assert.Equal(309 + 2, s.Length);
            Assert.Equal(double.MaxValue, double.Parse(s, System.Globalization.CultureInfo.InvariantCulture));
        }

        [Fact]
        public void FormatDoubleExpandsDenormMin()
        {
            string s = Fmt(double.Epsilon);
            Assert.StartsWith("0.", s);
            Assert.EndsWith("5", s);
            Assert.DoesNotContain("e", s);
            Assert.Equal(2 + 323 + 1, s.Length);
            Assert.Equal(double.Epsilon, double.Parse(s, System.Globalization.CultureInfo.InvariantCulture));
        }

        [Fact]
        public void FormatDoubleKeepsNonFiniteSpellings()
        {
            Assert.Equal("nan", Fmt(double.NaN));
            Assert.Equal("inf", Fmt(double.PositiveInfinity));
            Assert.Equal("-inf", Fmt(double.NegativeInfinity));
        }

        [Fact]
        public void FloatsRoundTripThroughEverySerializer()
        {
            var doc = OneCell(1e21);
            Assert.Equal("1000000000000000000000.0", Cell(Ison.Dumps(doc)));
            Assert.Equal("1000000000000000000000.0", Cell(Ison.DumpsCanonical(doc)));
            Assert.Contains("|1000000000000000000000.0", Ison.DumpsIsonl(doc));
            Assert.Contains("1000000000000000000000.0", Ison.Dumps(Ison.Loads(Ison.Dumps(doc))));
        }

        [Fact]
        public void ExponentTokenStaysAString()
        {
            var doc = Ison.Loads("table.t\nv\n\"1e21\"");
            Assert.Equal("1e21", doc.Blocks[0].Rows[0]["v"]);
            Assert.Equal("\"1e21\"", Cell(Ison.Dumps(doc)));
        }

        [Fact]
        public void CanonicalSortKeyIsThePlainDecimalRendering()
        {
            // As plain decimal "0.0000001" < "1000000000000000000000.0" (0x30 < 0x31).
            // The exponent forms would order the other way round
            // ("1e+21" < "1e-07", since '+' < '-').
            var doc = new Document();
            var block = new Block("table", "t");
            block.Fields.Add("v");
            block.Rows.Add(new Dictionary<string, object?> { ["v"] = 1e21 });
            block.Rows.Add(new Dictionary<string, object?> { ["v"] = 1e-7 });
            doc.Blocks.Add(block);
            Assert.Equal("table.t\nv\n0.0000001\n1000000000000000000000.0", Ison.DumpsCanonical(doc));
        }

        // ---- exact integers beyond Int64 ------------------------------------------

        [Theory]
        [InlineData("1234567890123456789012345")]
        [InlineData("-9223372036854775809")]
        [InlineData("9223372036854775808")]
        [InlineData("12345678901234567890123456789012345678")]
        public void BigIntegerTokenIsReadExactly(string token)
        {
            object? v = TypeInferrer.Infer(token);
            Assert.IsType<BigInteger>(v);
            Assert.Equal(BigInteger.Parse(token), (BigInteger)v!);
        }

        [Fact]
        public void LeadingZerosAreStrippedFromBigIntegers()
        {
            var doc = Ison.Loads("table.t\nv\n000123456789012345678901234");
            Assert.Equal(BigInteger.Parse("123456789012345678901234"), doc.Blocks[0].Rows[0]["v"]);
            Assert.Equal("123456789012345678901234", Cell(Ison.Dumps(doc)));
            Assert.Equal("123456789012345678901234", Cell(Ison.DumpsCanonical(doc)));
        }

        [Fact]
        public void ValuesInsideInt64StayLong()
        {
            Assert.IsType<long>(TypeInferrer.Infer("9223372036854775807"));
            Assert.IsType<long>(TypeInferrer.Infer("-9223372036854775808"));
            Assert.IsType<long>(TypeInferrer.Infer("00000000000000000000000012"));
            Assert.Equal(12L, TypeInferrer.Infer("00000000000000000000000012"));
        }

        [Fact]
        public void BigIntegerZeroIsWrittenAsZero()
        {
            var doc = OneCell(BigInteger.Zero);
            Assert.Equal("0", Cell(Ison.Dumps(doc)));
        }

        [Fact]
        public void BigIntegersWriteInEverySerializer()
        {
            var doc = Ison.Loads("table.t\nv\n-9223372036854775809");
            Assert.Equal("-9223372036854775809", Cell(Ison.Dumps(doc)));
            Assert.Equal("-9223372036854775809", Cell(Ison.DumpsCanonical(doc)));
            Assert.Contains("|-9223372036854775809", Ison.DumpsIsonl(doc));
            Assert.Contains("-9223372036854775809", Ison.DumpsCanonicalIsonl(doc));
        }

        [Fact]
        public void BigIntegersAreExactJsonNumbers()
        {
            var doc = Ison.Loads("table.t\nv\n1234567890123456789012345");
            string json = Ison.ToJson(doc);
            Assert.Contains("1234567890123456789012345", json);
            Assert.DoesNotContain("\"1234567890123456789012345\"", json);
        }

        [Fact]
        public void JsonBigIntegerNumbersAreReadExactly()
        {
            var doc = Ison.FromJson("{\"t\": [{\"v\": 1234567890123456789012345}]}");
            Assert.Equal(BigInteger.Parse("1234567890123456789012345"), doc.Blocks[0].Rows[0]["v"]);
        }

        [Fact]
        public void BigIntegerRowsSortByTheirDigits()
        {
            var doc = new Document();
            var block = new Block("table", "t");
            block.Fields.Add("v");
            block.Rows.Add(new Dictionary<string, object?> { ["v"] = 2L });
            block.Rows.Add(new Dictionary<string, object?> { ["v"] = BigInteger.Parse("1234567890123456789012345") });
            doc.Blocks.Add(block);
            Assert.Equal("table.t\nv\n1234567890123456789012345\n2", Ison.DumpsCanonical(doc));
        }

        [Fact]
        public void ReferenceToBigIdStaysExact()
        {
            string dumped = Ison.Dumps(Ison.Loads("table.t\na b\n:1234567890123456789012345 :user:1234567890123456789012345"));
            Assert.Equal(":1234567890123456789012345 :user:1234567890123456789012345", Cell(dumped));
        }

        // ---- number lookalikes by Unicode scalar ----------------------------------

        [Theory]
        [InlineData("٣٤")]            // BMP Arabic-Indic digits
        [InlineData("𝟏𝟐")]  // U+1D7CF U+1D7D0, astral Nd
        [InlineData("𝟏.𝟓")]
        [InlineData("-𝟏_𝟐")]
        [InlineData("1e𝟓")]
        public void NdDigitsAreNumberLookalikes(string s)
        {
            Assert.True(Quoted(s));
            Assert.Equal("\"" + s + "\"", Cell(Ison.Dumps(OneCell(s))));
        }

        [Theory]
        [InlineData("1٫5")]   // U+066B ARABIC DECIMAL SEPARATOR is not a '.'
        [InlineData("²")]
        [InlineData("½")]
        [InlineData("\uD835")] // lone high surrogate
        [InlineData("\uDFCF")] // lone low surrogate
        [InlineData("𝟏x")]
        public void OtherNumericsAreNotLookalikes(string s)
        {
            Assert.False(Quoted(s));
        }
    }
}
