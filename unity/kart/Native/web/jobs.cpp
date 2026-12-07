// The Web build has no threads, and joltc's thread pool always starts at least one, so this adds Jolt's own job
// system that runs every job on the calling thread. Freed with JPH_JobSystem_Destroy.
#include <Jolt/Jolt.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Physics/PhysicsSettings.h>

extern "C" JPH::JobSystem* JPH_JobSystemSingleThreaded_Create(uint32_t maxJobs)
{
	return new JPH::JobSystemSingleThreaded(maxJobs > 0 ? maxJobs : JPH::cMaxPhysicsJobs);
}
