#!/usr/bin/env bash
# Builds and runs an M5 audit program against the static OCCT 8.0.1 (Git Bash, Windows).
#   bash build.sh audit.cpp [args]
set -e
cd "$(dirname "$0")"
src=$1; shift
out="${CARGO_TARGET_DIR:-C:\\Users\\joshu\\cad\\target\\check}\\m5"
mkdir -p "$(cygpath -u "$out")"
exe="$out\\${src%.cpp}.exe"
vs="C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat"
o='C:\occt\install-8.0.1'
libs=$(cd /c/occt/install-8.0.1/win64/vc14/lib && ls *.lib | tr '\n' ' ')
cat > "$(cygpath -u "$out")/b.cmd" <<B
@call "$vs" >nul 2>nul
cl /nologo /diagnostics:classic /std:c++17 /Od /EHa /MD /bigobj /utf-8 /DWNT /D_CRT_SECURE_NO_WARNINGS /I "$o\\inc" "$(cygpath -w "$PWD/$src")" /Fo"$out\\\\" /Fe"$exe" /link /LIBPATH:"$o\\win64\\vc14\\lib" $libs user32.lib advapi32.lib gdi32.lib ws2_32.lib shell32.lib opengl32.lib winspool.lib
B
cmd //c "$(cygpath -w "$out")\\b.cmd" | grep -v 'Creating library\|^audit' || true
"$(cygpath -u "$exe")" "$@"
