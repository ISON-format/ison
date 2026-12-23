namespace IsonParser
{
    /// <summary>
    /// Whitespace that some ISON reader strips or splits on.
    /// </summary>
    /// <remarks>
    /// Every reader trims each line before reading it, with its language's own
    /// Unicode-aware trim, so whitespace at either end of a line is lost. A
    /// value holding any of these characters is therefore quoted, and a name
    /// holding one is refused. The set is the union across the seven
    /// implementations, so that all of them quote the same values and emit the
    /// same bytes:
    /// <list type="bullet">
    /// <item>Unicode White_Space: <c>char.IsWhiteSpace</c> here, Rust's
    /// <c>char::is_whitespace</c>, Go's <c>unicode.IsSpace</c>. Includes
    /// U+0085, U+00A0, U+2028, U+3000.</item>
    /// <item>U+001C..U+001F: Python's <c>str.strip</c> removes them.</item>
    /// <item>U+FEFF: JavaScript's <c>String.prototype.trim</c> removes it.</item>
    /// </list>
    /// Every character in the set is in the BMP, so a UTF-16 char test is exact.
    /// </remarks>
    internal static class IsonWhitespace
    {
        internal static bool Is(char c) =>
            char.IsWhiteSpace(c) || (c >= '\u001c' && c <= '\u001f') || c == '\ufeff';

        internal static bool AnyIn(string s)
        {
            foreach (char c in s)
            {
                if (Is(c)) return true;
            }
            return false;
        }

        /// <summary>
        /// Whether a bare value would be read as the "---" summary separator.
        /// This reader, ison-py, ison-js and ison-cpp take any line starting with
        /// "---" as the separator; ison-rust, ison-ts and ison-go only a line
        /// that is exactly "---". A value is quoted if any reader would misread it.
        /// </summary>
        internal static bool LooksLikeSummarySeparator(string s) =>
            s.StartsWith("---", System.StringComparison.Ordinal);
    }
}
