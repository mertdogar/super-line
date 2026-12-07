using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace SuperLine
{
    /// <summary>A predicate over a row, in the server's query language. Build one with <see cref="Q"/>.</summary>
    public sealed class Expr
    {
        internal readonly JObject Json;
        internal Expr(JObject json) => Json = json;
        public JObject ToJson() => (JObject)Json.DeepClone();
    }

    /// <summary>Filter builders. A field is a dot path into the row; a value is a string, number, bool or null.</summary>
    public static class Q
    {
        public static Expr And(params Expr[] args) => Group("and", args);
        public static Expr Or(params Expr[] args) => Group("or", args);
        public static Expr Not(Expr arg) => new Expr(new JObject { ["op"] = "not", ["arg"] = arg.Json });
        public static Expr Eq(string field, object value) => Leaf("eq", field, value);
        public static Expr Neq(string field, object value) => Leaf("neq", field, value);
        public static Expr Lt(string field, object value) => Leaf("lt", field, value);
        public static Expr Lte(string field, object value) => Leaf("lte", field, value);
        public static Expr Gt(string field, object value) => Leaf("gt", field, value);
        public static Expr Gte(string field, object value) => Leaf("gte", field, value);
        public static Expr In(string field, params object[] values) => new Expr(new JObject { ["op"] = "in", ["field"] = field, ["values"] = new JArray(values.Select(Scalar)) });
        public static Expr Like(string field, string pattern) => new Expr(new JObject { ["op"] = "like", ["field"] = field, ["pattern"] = pattern });
        public static Expr ILike(string field, string pattern) => new Expr(new JObject { ["op"] = "ilike", ["field"] = field, ["pattern"] = pattern });
        /// <summary>The array at the field holds the value.</summary>
        public static Expr Has(string field, object value) => Leaf("has", field, value);

        static Expr Group(string op, Expr[] args) => new Expr(new JObject { ["op"] = op, ["args"] = new JArray(args.Select(a => a.Json)) });
        static Expr Leaf(string op, string field, object value) => new Expr(new JObject { ["op"] = op, ["field"] = field, ["value"] = Scalar(value) });
        static JToken Scalar(object value) => value == null ? JValue.CreateNull() : value as JValue ?? new JValue(value);
    }

    public readonly struct OrderBy
    {
        public readonly string Field;
        public readonly bool Descending;
        public OrderBy(string field, bool descending = false)
        {
            Field = field;
            Descending = descending;
        }
    }

    /// <summary>What a subscription asks for. Empty means every row the server lets this connection read.</summary>
    public sealed class CollectionQuery
    {
        public Expr Filter;
        public IReadOnlyList<OrderBy> OrderBy;
        public int? Limit;
        public int? Offset;

        internal JObject ToJson()
        {
            var q = new JObject();
            if (Filter != null) q["filter"] = Filter.Json;
            if (OrderBy != null && OrderBy.Count > 0)
                q["orderBy"] = new JArray(OrderBy.Select(o => new JObject { ["field"] = o.Field, ["dir"] = o.Descending ? "desc" : "asc" }));
            if (Limit != null) q["limit"] = Limit.Value;
            if (Offset != null) q["offset"] = Offset.Value;
            return q;
        }
    }

    /// <summary>The server's query evaluator, so a client keeps the rows the server would. Strings order by code point.</summary>
    internal static class QueryEval
    {
        static JToken Field(JToken row, string path)
        {
            var cur = row;
            foreach (var seg in path.Split('.'))
            {
                if (!(cur is JObject o)) return null;
                cur = o[seg];
            }
            return cur;
        }

        static bool IsNumber(JToken t) => t.Type == JTokenType.Integer || t.Type == JTokenType.Float;

        static bool ScalarEq(JToken a, JToken b)
        {
            if (a == null) return false;
            if (IsNumber(a) && IsNumber(b)) return (double)a == (double)b;
            if (a.Type != b.Type) return false;
            switch (a.Type)
            {
                case JTokenType.String: return string.Equals((string)a, (string)b, StringComparison.Ordinal);
                case JTokenType.Boolean: return (bool)a == (bool)b;
                case JTokenType.Null: return true;
                default: return false;
            }
        }

        static int CompareText(string a, string b)
        {
            var n = Math.Min(a.Length, b.Length);
            for (var i = 0; i < n; i++)
            {
                int x = a[i], y = b[i];
                if (x == y) continue;
                if (x >= 0xd800 && y >= 0xd800)
                {
                    x += x < 0xe000 ? 0x2000 : -0x800;
                    y += y < 0xe000 ? 0x2000 : -0x800;
                }
                return x < y ? -1 : 1;
            }
            return a.Length.CompareTo(b.Length);
        }

        static int? Compare(JToken a, JToken b)
        {
            if (a == null || b == null) return null;
            if (a.Type == JTokenType.String && b.Type == JTokenType.String) return CompareText((string)a, (string)b);
            if (IsNumber(a) && IsNumber(b)) return ((double)a).CompareTo((double)b);
            return null;
        }

        static bool Like(string pattern, bool ignoreCase, string value)
        {
            var re = new StringBuilder("^");
            foreach (var ch in pattern) re.Append(ch == '%' ? ".*" : ch == '_' ? "." : Regex.Escape(ch.ToString()));
            re.Append('$');
            var options = RegexOptions.Singleline | RegexOptions.CultureInvariant;
            if (ignoreCase) options |= RegexOptions.IgnoreCase;
            return Regex.IsMatch(value, re.ToString(), options);
        }

        public static bool Matches(JObject expr, JToken row)
        {
            if (expr == null) return true;
            var op = (string)expr["op"];
            switch (op)
            {
                case "and": return expr["args"].All(e => Matches((JObject)e, row));
                case "or": return expr["args"].Any(e => Matches((JObject)e, row));
                case "not": return !Matches((JObject)expr["arg"], row);
            }
            var v = Field(row, (string)expr["field"]);
            switch (op)
            {
                case "eq": return ScalarEq(v, expr["value"]);
                case "neq": return !ScalarEq(v, expr["value"]);
                case "in": return expr["values"].Any(x => ScalarEq(v, x));
                case "like":
                case "ilike": return v != null && v.Type == JTokenType.String && Like((string)expr["pattern"], op == "ilike", (string)v);
                case "has": return v is JArray list && list.Any(x => ScalarEq(x, expr["value"]));
            }
            var c = Compare(v, expr["value"]);
            if (c == null) return false;
            switch (op)
            {
                case "lt": return c < 0;
                case "lte": return c <= 0;
                case "gt": return c > 0;
                case "gte": return c >= 0;
                default: return false;
            }
        }

        static int CompareForSort(JToken a, JToken b)
        {
            bool an = a == null || a.Type == JTokenType.Null, bn = b == null || b.Type == JTokenType.Null;
            if (an || bn) return an == bn ? 0 : an ? 1 : -1;
            return Compare(a, b) ?? 0;
        }

        /// <summary>Order and trim to the limit. No offset: the server's snapshot already skipped it.</summary>
        public static JObject[] View(IEnumerable<JObject> rows, CollectionQuery query)
        {
            IEnumerable<JObject> list = rows;
            if (query.OrderBy != null && query.OrderBy.Count > 0)
                list = list.OrderBy(r => r, Comparer<JObject>.Create((a, b) =>
                {
                    foreach (var o in query.OrderBy)
                    {
                        var c = CompareForSort(Field(a, o.Field), Field(b, o.Field));
                        if (c != 0) return o.Descending ? -c : c;
                    }
                    return 0;
                }));
            if (query.Limit != null) list = list.Take(query.Limit.Value);
            return list.ToArray();
        }
    }
}
