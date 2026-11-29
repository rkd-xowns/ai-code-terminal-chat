#!/bin/zsh
# 맥 앱을 만들어 ~/Applications/<이름>.app 에 넣는다. 다시 실행하면 새로 만든다.
#   ./build.sh            → 내 맥용 (이름 NAME, 기본 'Claude 터미널')
#   ./build.sh release    → 배포용 'AI Code Terminal Chat.zip'을 build/에 만든다 (설치는 안 함)
set -e
cd "$(dirname "$0")"
if [ "$1" = release ]; then NAME="AI Code Terminal Chat"; BUNDLE=com.nadogaebal.aicodeterminalchat
else NAME="${NAME:-Claude 터미널}"; BUNDLE=com.nadogaebal.claudechat; fi
APP="$HOME/Applications/$NAME.app"
OUT="build/$NAME.app"
rm -rf build && mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"

# 서버와 화면을 앱 안에 넣는다. node·claude 위치는 앱이 켜질 때 찾는다.
cp ../server.mjs ../index.html "$OUT/Contents/Resources/"
[ "$1" = release ] && touch "$OUT/Contents/Resources/public" # 공개판 표시: server.mjs가 로컬 정리 시험(비교 기록)만 끔
# 배포판 화면 제목은 앱 이름으로 ("Claude"는 Anthropic 상표)
[ "$1" = release ] && sed -i '' -e "s/Claude 채팅 · 터미널 모드/$NAME/" -e "s|<title>Claude 채팅 (터미널)</title>|<title>$NAME</title>|" "$OUT/Contents/Resources/index.html"
swiftc -O App.swift -o "$OUT/Contents/MacOS/ClaudeTerminal"

[ -f icon.png ] || swift icon.swift icon.png
mkdir build/icon.iconset
for s in 16 32 128 256 512; do
  sips -z $s $s icon.png --out build/icon.iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) icon.png --out build/icon.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/icon.iconset -o "$OUT/Contents/Resources/AppIcon.icns"

cat > "$OUT/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE</string>
  <key>CFBundleExecutable</key><string>ClaudeTerminal</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
EOF

xattr -cr "$OUT"
codesign --force -s - "$OUT" # 임시 서명 (Apple 공증 없음)
if [ "$1" = release ]; then
  mkdir -p dist && rm -f dist/AI-Code-Terminal-Chat.zip
  S=$(mktemp -d) && cp -R "$OUT" ../CLAUDE.example.md ../LICENSE "$S/" # 규칙 예시 파일도 zip에 같이 넣음
  ditto -c -k --norsrc --noextattr --noacl "$S" dist/AI-Code-Terminal-Chat.zip && rm -rf "$S" # build/는 다음 빌드 때 지워지므로 dist/에
  echo "완성: $(pwd)/dist/AI-Code-Terminal-Chat.zip"; exit 0
fi
mkdir -p "$HOME/Applications"
rm -rf "$APP" && cp -R "$OUT" "$APP"
echo "완성: $APP"
