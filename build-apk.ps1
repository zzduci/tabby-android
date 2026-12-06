# Build Tabby Android APK without Gradle/AGP, using the local Android SDK tools.
# Usage: pwsh -File build-apk.ps1
$ErrorActionPreference = 'Continue'

$SDK         = "C:\Users\Michael\AppData\Local\Android\Sdk"
$BT          = Join-Path $SDK "build-tools\36.0.0"
$PLATFORM    = Join-Path $SDK "platforms\android-37.0"
$ANDROID_JAR = Join-Path $PLATFORM "android.jar"
$JBR         = "C:\Program Files\Android\Android Studio\jbr"
$JAVA        = Join-Path $JBR "bin\java.exe"
$JAVAC       = Join-Path $JBR "bin\javac.exe"
$KEYTOOL     = Join-Path $JBR "bin\keytool.exe"
$JSCH        = Join-Path $PSScriptRoot "libs\jsch-0.2.20.jar"
$env:JAVA_HOME = $JBR
$env:PATH = (Join-Path $JBR "bin") + ";" + $env:PATH

$APP         = $PSScriptRoot
$OUT         = Join-Path $APP "build"
$GEN         = Join-Path $OUT "gen"
$CLASSES     = Join-Path $OUT "classes"
$RES_FLAT    = Join-Path $OUT "res-flat"

$MIN_SDK = 21
$TARGET_SDK = 34

Write-Host "== Cleaning ==" -ForegroundColor Cyan
Remove-Item -Recurse -Force $OUT -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $OUT,$GEN,$CLASSES,$RES_FLAT | Out-Null

Write-Host "== aapt2 compile (resources) ==" -ForegroundColor Cyan
$resDir = Join-Path $APP "res"
$resFiles = Get-ChildItem -Recurse -File $resDir -ErrorAction SilentlyContinue
if ($resFiles) {
    & (Join-Path $BT "aapt2.exe") compile --dir $resDir -o $RES_FLAT
    if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }
}

Write-Host "== aapt2 link (manifest + assets) ==" -ForegroundColor Cyan
$linkArgs = @(
    "link",
    "-o", (Join-Path $OUT "base.apk"),
    "-I", $ANDROID_JAR,
    "--manifest", (Join-Path $APP "AndroidManifest.xml"),
    "-A", (Join-Path $APP "assets"),
    "--java", $GEN,
    "--min-sdk-version", "$MIN_SDK",
    "--target-sdk-version", "$TARGET_SDK",
    "--auto-add-overlay"
)
$flat = Get-ChildItem -Recurse -File $RES_FLAT -Filter *.flat -ErrorAction SilentlyContinue
if ($flat) { $linkArgs += ($flat | ForEach-Object { $_.FullName }) }
& (Join-Path $BT "aapt2.exe") @linkArgs
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "== javac (compile java + R.java) ==" -ForegroundColor Cyan
$srcFiles = @()
$srcFiles += (Get-ChildItem -Recurse -File (Join-Path $APP "src") -Filter *.java | ForEach-Object { $_.FullName })
$rJava = Get-ChildItem -Recurse -File $GEN -Filter R.java -ErrorAction SilentlyContinue | Select-Object -First 1
if ($rJava) { $srcFiles += $rJava.FullName }
& $JAVAC --release 11 -encoding UTF-8 -classpath "$ANDROID_JAR;$JSCH" -d $CLASSES @srcFiles 2>$null
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "== d8 (dex) ==" -ForegroundColor Cyan
$classList = Get-ChildItem -Recurse -File $CLASSES -Filter *.class | ForEach-Object { $_.FullName }
$d8Inputs = @()
$d8Inputs += $classList
$d8Inputs += $JSCH
& (Join-Path $BT "d8.bat") --lib $ANDROID_JAR --min-api $MIN_SDK --output $OUT @d8Inputs
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }
$dex = Join-Path $OUT "classes.dex"
if (!(Test-Path $dex)) { throw "classes.dex not produced" }

Write-Host "== package APK (add classes.dex + zipalign) ==" -ForegroundColor Cyan
$unsigned = Join-Path $OUT "unsigned.apk"
$aligned  = Join-Path $OUT "aligned.apk"
Copy-Item (Join-Path $OUT "base.apk") $unsigned -Force
# add classes.dex as STORED entry at archive root using python zipfile
$py = @'
import sys, zipfile, os
src, dex, dst, libdir = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
with zipfile.ZipFile(src, 'r') as zin:
    with zipfile.ZipFile(dst, 'w') as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            ct = item.compress_type
            if item.filename == 'resources.arsc':
                ct = zipfile.ZIP_STORED  # keep uncompressed & 4-byte aligned
            zout.writestr(item, data, compress_type=ct)
        zout.writestr('classes.dex', open(dex, 'rb').read(), compress_type=zipfile.ZIP_STORED)
        if os.path.isdir(libdir):
            for abi in os.listdir(libdir):
                ad = os.path.join(libdir, abi)
                if not os.path.isdir(ad):
                    continue
                for fn in os.listdir(ad):
                    p = os.path.join(ad, fn)
                    if os.path.isfile(p):
                        zout.writestr('lib/' + abi + '/' + fn, open(p, 'rb').read(), compress_type=zipfile.ZIP_STORED)
print('packaged dex + libs')
'@
$pyPath = Join-Path $OUT "adddex.py"
Set-Content -Path $pyPath -Value $py -Encoding UTF8
python $pyPath $unsigned $dex $aligned (Join-Path $APP "lib")
if ($LASTEXITCODE -ne 0) { throw "add dex failed" }

& (Join-Path $BT "zipalign.exe") -f -p 4 $aligned (Join-Path $OUT "aligned2.apk")
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "== keystore + sign ==" -ForegroundColor Cyan
$ks = Join-Path $APP "debug.keystore"
if (!(Test-Path $ks)) {
    & $KEYTOOL -genkeypair -v -keystore $ks -storepass android -alias androiddebugkey `
        -keypass android -keyalg RSA -keysize 2048 -validity 10000 `
        -dname "CN=Android Debug,O=Android,C=US" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}
$final = Join-Path $OUT "tabby-android.apk"
& (Join-Path $BT "apksigner.bat") sign --ks $ks --ks-pass pass:android --key-pass pass:android `
    --out $final (Join-Path $OUT "aligned2.apk")
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

& (Join-Path $BT "apksigner.bat") verify --print-certs $final

Write-Host "`n== DONE ==" -ForegroundColor Green
Write-Host "APK: $final"
Get-Item $final | Select-Object FullName,Length
exit 0
