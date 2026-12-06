using UnityEngine;

namespace Kart
{
    /// <summary>Where a crate starts: a 0.8 m cube of 20 kg on the server.</summary>
    public sealed class TrackProp : MonoBehaviour
    {
        void OnDrawGizmos()
        {
            Gizmos.color = new Color(0.8f, 0.5f, 0.2f);
            Gizmos.matrix = transform.localToWorldMatrix;
            Gizmos.DrawWireCube(Vector3.zero, Vector3.one * 0.8f);
        }
    }
}
