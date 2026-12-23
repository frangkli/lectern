{
  src,
  lib,
  stdenvNoCC,
  nodejs_26,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  gitMinimal,
  makeWrapper,
  curl,
}:

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "lectern";
  version = src.shortRev or "dev";
  inherit src;

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-m01nZ0acKbz09/GWhT6k+vVYHlmWla/34YK/MTsWgSA=";
  };

  nativeBuildInputs = [
    nodejs_26
    pnpm_12
    pnpmConfigHook
    gitMinimal
    makeWrapper
  ];
  env.ASTRO_TELEMETRY_DISABLED = "1";

  buildPhase = ''
    runHook preBuild
    # Astro embeds a random server island key even though Lectern uses no islands.
    # Generate it at startup to keep both the key and randomness out of the store.
    keygen='process.getBuiltinModule("node:crypto").randomBytes(32).toString("base64")'
    key=$(node -p "$keygen")
    ASTRO_KEY="$key" pnpm build
    substituteInPlace dist/server/entry.mjs --replace-fail "\"$key\"" "$keygen"
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm test --run
    # Astro only warns if a provider fails. Require every pinned subset and style.
    sha256sum node_modules/@fontsource-variable/*/files/*.woff2 | cut -d' ' -f1 | sort > expected
    sha256sum dist/client/_astro/fonts/*.woff2 | cut -d' ' -f1 | sort | diff expected -
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    install -Dm644 LICENSE "$out/share/licenses/lectern/LICENSE"
    for font in hanken-grotesk geist-mono; do
      install -Dm644 "node_modules/@fontsource-variable/$font/LICENSE" "$out/share/licenses/lectern/$font"
    done

    mkdir -p "$out/lib/lectern"
    cp package.json pnpm-lock.yaml "$out/lib/lectern/"
    mv dist "$out/lib/lectern/"
    pnpm --dir "$out/lib/lectern" install \
      --offline --prod --ignore-scripts --frozen-lockfile
    makeWrapper ${lib.getExe nodejs_26} "$out/bin/lectern" \
      --prefix PATH : ${lib.makeBinPath [ gitMinimal ]} \
      --run 'export HOST="''${HOST:-127.0.0.1}"' \
      --add-flags "$out/lib/lectern/dist/server/entry.mjs"
    runHook postInstall
  '';

  doInstallCheck = true;
  nativeInstallCheckInputs = [ curl ];
  installCheckPhase = ''
    runHook preInstallCheck
    export LECTERN_ROOTS="$TMPDIR/repos" LECTERN_NOTES="$TMPDIR/notes"
    git init -q -b main "$LECTERN_ROOTS/sample"
    printf '%s\n' --- 'audience: owner' --- '# Visible' > "$LECTERN_ROOTS/sample/public.md"
    echo '# Hidden' > "$LECTERN_ROOTS/sample/private.md"
    (
      cd "$TMPDIR"
      PATH= HOST= PORT=7777 "$out/bin/lectern" &
      pid=$!
      trap 'kill "$pid"; wait "$pid" || true' EXIT
      url=http://127.0.0.1:7777
      curl -fs --retry-connrefused --retry 4 --retry-delay 1 --max-time 10 \
        "$url/sample/main/public.md" -o page
      grep -q Visible page
      for path in /sample/main/private.md /raw/sample/main/private.md; do
        test "$(curl -sS -o /dev/null -w '%{http_code}' "$url$path")" = 404
      done
      curl -fsS "$url/_image?href=/icon-192.png&w=32&f=png" -o icon.png
      # Check the PNG dimensions so returning the original icon would fail too.
      node -e '
        const png = require("node:fs").readFileSync("icon.png");
        const assert = require("node:assert/strict");
        assert.equal(png.readUInt32BE(16), 32);
        assert.equal(png.readUInt32BE(20), 32);
      '
    )
    runHook postInstallCheck
  '';

  meta = {
    description = "Read owner-marked documents from Git worktrees and notes";
    homepage = "https://github.com/frangkli/lectern";
    license = with lib.licenses; [
      mit
      ofl
    ];
    mainProgram = "lectern";
    platforms = [ "x86_64-linux" ];
  };
})
