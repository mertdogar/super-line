using System.Collections.Generic;

namespace SuperLine
{
    /// <summary>What a transport tells the client about one connection. Any thread may call these.</summary>
    public interface ITransportHooks
    {
        void OnOpen();
        void OnMessage(string text);
        /// <summary>Called exactly once per connection, whatever ended it. 1006 when no close code is known; the reason is "" when none came.</summary>
        void OnClose(int code, string reason);
    }

    /// <summary>One live connection a transport opened.</summary>
    public interface IRawConnection
    {
        bool Writable { get; }
        void Send(string text);
        void Close(int code = 1000, string reason = "");
        /// <summary>Drop the connection without a closing handshake.</summary>
        void Terminate();
    }

    /// <summary>Carries client↔server frames. Handshake params travel with the connect, as the server's Handshake query.</summary>
    public interface IClientTransport
    {
        IRawConnection Connect(IReadOnlyDictionary<string, string> handshakeParams, ITransportHooks hooks);
    }
}
