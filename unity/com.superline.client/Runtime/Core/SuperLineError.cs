using System;
using Newtonsoft.Json.Linq;

namespace SuperLine
{
    /// <summary>The error a super-line server or client reports: a code from <see cref="ErrorCodes"/> or the app's own.</summary>
    public class SuperLineError : Exception
    {
        public string Code { get; }
        public JToken Detail { get; }

        public SuperLineError(string code, string message = null, JToken data = null) : base(message ?? code)
        {
            Code = code;
            Detail = data;
        }

        public override string ToString() => $"SuperLineError({Code}): {Message}";
    }

    public static class ErrorCodes
    {
        public const string BadRequest = "BAD_REQUEST";
        public const string Unauthorized = "UNAUTHORIZED";
        public const string Forbidden = "FORBIDDEN";
        public const string NotFound = "NOT_FOUND";
        public const string Timeout = "TIMEOUT";
        public const string Validation = "VALIDATION";
        public const string Disconnected = "DISCONNECTED";
        public const string Internal = "INTERNAL";
        public const string Conflict = "CONFLICT";
    }
}
