cmake_minimum_required(VERSION 3.22.1)
project(nckik_usb_audio LANGUAGES CXX)

add_library(nckik_usb_audio SHARED nckik_usb_audio.cpp)
target_compile_features(nckik_usb_audio PRIVATE cxx_std_17)
target_compile_options(nckik_usb_audio PRIVATE -O2 -fvisibility=hidden -fno-exceptions -fno-rtti)
target_link_options(nckik_usb_audio PRIVATE
    -Wl,--gc-sections -Wl,-z,max-page-size=16384
    $<$<CONFIG:Release>:-Wl,--strip-debug>)
target_link_libraries(nckik_usb_audio PRIVATE log)
