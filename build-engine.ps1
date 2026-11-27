$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force build | Out-Null
$gcc = Get-Command gcc -ErrorAction SilentlyContinue
$useGcc = $false
if ($gcc) { try { & $gcc.Source --version | Out-Null; $useGcc = $LASTEXITCODE -eq 0 } catch {} }
foreach ($name in @('demo','balancer')) {
    if ($useGcc) {
        & gcc -std=gnu11 -O2 "engine/$name.c" -o "build/loadsphere-v2-$name.exe" -lws2_32
    } else {
        $llvm = Get-ChildItem 'C:/Program Files/Unity/Hub/Editor/*/Editor/Data/PlaybackEngines/WebGLSupport/BuildTools/Emscripten/llvm' -Directory | Select-Object -First 1
        if (!$llvm) { throw 'A working MinGW GCC compiler is required.' }
        & "$llvm/clang.exe" --target=i686-w64-mingw32 -std=gnu11 -O2 -isystem C:/MinGW/include -c "engine/$name.c" -o "build/$name.o"
        if ($LASTEXITCODE) { throw "Compile failed for $name" }
        & "$llvm/lld.exe" -flavor gnu -m i386pe -o "build/loadsphere-v2-$name.exe" C:/MinGW/lib/crt2.o "build/$name.o" -LC:/MinGW/lib -LC:/MinGW/lib/gcc/mingw32/6.3.0 --start-group -lws2_32 -lmingw32 -lgcc -lmoldname -lmingwex -lmsvcrt -lkernel32 --end-group
    }
    if ($LASTEXITCODE) { throw "Build failed for $name" }
}


