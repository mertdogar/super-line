cmake_minimum_required(VERSION 3.16 FATAL_ERROR)
project(joltc_web CXX C)

add_subdirectory(${JOLTC_ROOT} joltc)
target_sources(joltc PRIVATE ${CMAKE_CURRENT_LIST_DIR}/jobs.cpp)
target_include_directories(joltc PRIVATE ${JOLT_PHYSICS_ROOT})
