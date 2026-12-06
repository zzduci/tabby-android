# Build native PTY library (libpty.so) for arm64-v8a and armeabi-v7a using the NDK.
$ErrorActionPreference = 'Continue'
$APP = $PSScriptRoot
$NDK = Join-Path $APP "ndk\android-ndk-r26d"
if (!(Test-Path $NDK)) {
    $cand = Get-ChildItem (Join-Path $APP "ndk") -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cand) { $NDK = $cand.FullName }
}
Write-Host "NDK: $NDK"
$TOOL = Join-Path $NDK "toolchains\llvm\prebuilt\windows-x86_64\bin"
$SRC = Join-Path $APP "jni\pty.c"
$outArm64 = Join-Path $APP "lib\arm64-v8a"
$outArm = Join-Path $APP "lib\armeabi-v7a"
New-Item -ItemType Directory -Force $outArm64, $outArm | Out-Null

Write-Host "== build arm64-v8a ==" -ForegroundColor Cyan
& (Join-Path $TOOL "aarch64-linux-android21-clang.cmd") -shared -fPIC -O2 -o (Join-Path $outArm64 "libpty.so") $SRC
Write-Host "arm64 exit: $LASTEXITCODE"

Write-Host "== build armeabi-v7a ==" -ForegroundColor Cyan
& (Join-Path $TOOL "armv7a-linux-androideabi21-clang.cmd") -shared -fPIC -O2 -o (Join-Path $outArm "libpty.so") $SRC
Write-Host "arm exit: $LASTEXITCODE"

Get-ChildItem -Recurse $APP\lib -Filter libpty.so | Select-Object FullName, Length
