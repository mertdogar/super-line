using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine
{
    public enum AuthStatus { Guest, Authed }

    /// <summary>The auth lifecycle state. Immutable: every change is a new instance.</summary>
    public sealed class AuthState
    {
        /// <summary>Whether there is a confirmed authenticated session right now; describes the live session, not a pending one.</summary>
        public AuthStatus Status { get; internal set; }
        /// <summary>A session replacement is in flight; the other fields keep describing the live one meanwhile.</summary>
        public bool Pending { get; internal set; }
        /// <summary>Why a presented credential was refused or the credential source failed; null otherwise.</summary>
        public string Error { get; internal set; }
        public string UserId { get; internal set; }
        public string DisplayName { get; internal set; }
        public IReadOnlyList<string> Roles { get; internal set; } = Array.Empty<string>();

        internal static AuthState Guest() => new AuthState();
        internal AuthState With(Action<AuthState> change)
        {
            var s = (AuthState)MemberwiseClone();
            change(s);
            return s;
        }
    }

    /// <summary>Where the access token is kept between launches.</summary>
    public interface ITokenStorage
    {
        string Get();
        void Set(string token);
    }

    public sealed class MemoryTokenStorage : ITokenStorage
    {
        string token;
        public string Get() => token;
        public void Set(string value) => token = value;
    }

    public sealed class AuthClientOptions
    {
        /// <summary>The role to connect as once authenticated, e.g. "user".</summary>
        public string AuthedRole;
        /// <summary>Build a client for a role and handshake params. The app owns the transport and URL here.</summary>
        public Func<string, IDictionary<string, string>, SuperLineClient> Connect;
        /// <summary>Default: in memory only. In Unity, <c>PlayerPrefsTokenStorage</c>.</summary>
        public ITokenStorage Storage;
        /// <summary>The handshake param the token rides under: "token" (default) for access tokens, "jwt" for server-minted assertions.</summary>
        public string TokenParam = "token";
        /// <summary>
        /// The credential source, when tokens come from elsewhere (e.g. your backend vends an assertion after a platform login).
        /// Replaces the storage restore; consulted at boot and on every <see cref="AuthClient.Reauthenticate"/>. Return null
        /// to stay unauthenticated. Its result is not stored.
        /// </summary>
        public Func<Task<string>> ResolveToken;
    }

    /// <summary>
    /// Guest ↔ signed-in, as session replacement: a connection's role and credential are fixed at connect, so every
    /// identity change opens a new connection and closes the old one only once the new one is confirmed.
    /// </summary>
    public sealed class AuthClient
    {
        public const string GuestRole = "guest";

        sealed class Identity
        {
            public string Token { get; set; }
            public string UserId { get; set; }
            public string DisplayName { get; set; }
            public List<string> Roles { get; set; }
        }

        readonly AuthClientOptions opts;
        readonly ITokenStorage storage;
        readonly object gate = new object();
        SuperLineClient current;
        AuthState state = AuthState.Guest();

        public event Action<AuthState> Changed;

        /// <summary>Completes once the boot consultation of the credential source settled.</summary>
        public Task Ready { get; }

        public AuthClient(AuthClientOptions opts)
        {
            this.opts = opts ?? throw new ArgumentNullException(nameof(opts));
            if (opts.Connect == null) throw new ArgumentException("Connect is required", nameof(opts));
            if (string.IsNullOrEmpty(opts.AuthedRole)) throw new ArgumentException("AuthedRole is required", nameof(opts));
            storage = opts.Storage ?? new MemoryTokenStorage();
            Begin();
            Ready = Transition();
        }

        /// <summary>The live client: guest before sign-in, the authed role after. Opened on first use.</summary>
        public SuperLineClient Client
        {
            get
            {
                lock (gate) return current ??= GuestClient();
            }
        }

        public AuthState State
        {
            get
            {
                lock (gate) return state;
            }
        }

        public async Task SignUp(string email, string password, string displayName)
        {
            Begin();
            try
            {
                Login(await Client.Request<Identity>("signUp", new { email, password, displayName }));
            }
            catch
            {
                Settle(s => { });
                throw;
            }
        }

        public async Task SignIn(string email, string password)
        {
            Begin();
            try
            {
                Login(await Client.Request<Identity>("signIn", new { email, password }));
            }
            catch
            {
                Settle(s => { });
                throw;
            }
        }

        /// <summary>Revokes the session server-side (best effort) and drops to guest.</summary>
        public async Task SignOut()
        {
            Begin();
            try
            {
                await Client.Request("signOut");
            }
            catch
            {
            }
            storage.Set(null);
            Swap(GuestClient(), AuthState.Guest());
        }

        /// <summary>
        /// Re-consult the credential source and replace the session with what it yields. Never destroys a session it could not
        /// replace: a refused credential or a failing source leaves the live one and sets <see cref="AuthState.Error"/>.
        /// Faults with <c>CONFLICT</c> only when another transition is in flight.
        /// </summary>
        public Task<AuthState> Reauthenticate()
        {
            try
            {
                Begin();
            }
            catch (Exception e)
            {
                return Task.FromException<AuthState>(e);
            }
            return Transition();
        }

        async Task<AuthState> Transition()
        {
            string token;
            try
            {
                token = opts.ResolveToken != null ? await opts.ResolveToken() : storage.Get();
            }
            catch (Exception e)
            {
                return Settle(s => s.Error = Reason(e));
            }
            if (string.IsNullOrEmpty(token))
            {
                if (State.Status != AuthStatus.Authed) return Settle(s => s.Error = null);
                storage.Set(null);
                return Swap(GuestClient(), AuthState.Guest());
            }
            var candidate = AuthedClient(token);
            JToken me;
            try
            {
                me = await candidate.Request("whoami");
            }
            catch (Exception e)
            {
                candidate.Close();
                return Settle(s => s.Error = Reason(e));
            }
            if (me == null || me.Type == JTokenType.Null)
            {
                candidate.Close();
                return Settle(s => s.Error = "the token was rejected");
            }
            return Swap(candidate, new AuthState
            {
                Status = AuthStatus.Authed,
                UserId = (string)me["userId"],
                DisplayName = (string)me["displayName"],
                Roles = me["roles"]?.ToObject<List<string>>() ?? new List<string>(),
            });
        }

        void Login(Identity id)
        {
            storage.Set(id.Token);
            Swap(AuthedClient(id.Token), new AuthState
            {
                Status = AuthStatus.Authed,
                UserId = id.UserId,
                DisplayName = id.DisplayName,
                Roles = id.Roles ?? new List<string>(),
            });
        }

        SuperLineClient GuestClient() => opts.Connect(GuestRole, new Dictionary<string, string>());

        SuperLineClient AuthedClient(string token) => opts.Connect(opts.AuthedRole, new Dictionary<string, string> { [opts.TokenParam ?? "token"] = token });

        void Begin()
        {
            lock (gate)
            {
                if (state.Pending) throw new SuperLineError(ErrorCodes.Conflict, "an auth transition is already in flight");
                state = state.With(s => s.Pending = true);
            }
            Changed?.Invoke(State);
        }

        AuthState Settle(Action<AuthState> change)
        {
            AuthState next;
            lock (gate) next = state = state.With(s =>
            {
                s.Pending = false;
                change(s);
            });
            Changed?.Invoke(next);
            return next;
        }

        AuthState Swap(SuperLineClient next, AuthState s)
        {
            SuperLineClient prev;
            lock (gate)
            {
                prev = current;
                current = next;
                state = s;
            }
            if (prev != null && prev != next) prev.Close();
            Changed?.Invoke(s);
            return s;
        }

        static string Reason(Exception e) => string.IsNullOrEmpty(e.Message) ? "the token was rejected" : e.Message;
    }
}
