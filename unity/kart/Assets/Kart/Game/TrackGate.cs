using UnityEngine;

namespace Kart
{
    /// <summary>
    /// A checkpoint, in driving order; the first is the start and finish line. A kart passes it crossing the plane through
    /// its position in the direction of its +z, within halfWidth to either side and halfHeight above or below.
    /// </summary>
    public sealed class TrackGate : MonoBehaviour
    {
        public float halfWidth = 6;
        public float halfHeight = 3;

        void OnDrawGizmos()
        {
            Gizmos.color = Color.yellow;
            Gizmos.matrix = Matrix4x4.TRS(transform.position, Quaternion.LookRotation(transform.forward), Vector3.one);
            Gizmos.DrawWireCube(Vector3.zero, new Vector3(halfWidth * 2, halfHeight * 2, 0.05f));
        }
    }
}
