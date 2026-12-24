#!/usr/bin/env bash
# sireader-test-mode.sh
# 思阅 (SiReader) 本地测试模式：把会员权益默认置为「永久会员」，仅用于本地功能测试。
#
# 用法：
#   bash sireader-test-mode.sh              # 打补丁（自动备份 + 语法校验）
#   bash sireader-test-mode.sh revert       # 还原
#   bash sireader-test-mode.sh apply /path/to/index.js
#
# 已验证版本：v3.2.15 / v3.2.16
# 依赖：perl（Git Bash / macOS / Linux 自带），node 可选（用于语法校验）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ACTION="apply"
TARGET="$SCRIPT_DIR/index.js"

case "${1:-}" in
  revert|--revert)
    ACTION="revert"
    [ -n "${2:-}" ] && TARGET="$2"
    ;;
  apply|--apply)
    [ -n "${2:-}" ] && TARGET="$2"
    ;;
  "")
    ;;
  *)
    TARGET="$1"
    ;;
esac

BAK="$TARGET.bak-test"

if [ "$ACTION" = "revert" ]; then
  if [ ! -f "$BAK" ]; then
    echo "找不到备份：$BAK" >&2
    exit 1
  fi
  cp -f "$BAK" "$TARGET"
  echo "已还原：$TARGET"
  exit 0
fi

if [ ! -f "$TARGET" ]; then
  echo "找不到文件：$TARGET" >&2
  exit 1
fi

if ! command -v perl >/dev/null 2>&1; then
  echo "需要 perl，但当前环境找不到。" >&2
  exit 1
fi

if grep -q '__SIR_TEST_LIFETIME' "$TARGET"; then
  echo "已经是测试模式，无需重复打补丁。"
  exit 0
fi

if [ ! -f "$BAK" ]; then
  cp -f "$TARGET" "$BAK"
  echo "已备份到 $BAK"
fi

perl -0777 - "$TARGET" <<'PERL'
use strict;
use warnings;

my $file = shift @ARGV;
open my $in, '<:raw', $file or die "无法读取 $file: $!";
local $/;
my $src = <$in>;
close $in;

# 每条：函数签名正则（只依赖函数名，不依赖参数名/压缩变量名） -> 紧跟 { 后插入的代码
my @patches = (
  {
    name => 'isUsable',
    re   => qr/static\s+isUsable\s*\(.*?\)\s*\{/,
    ins  => 'if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;',
  },
  {
    name => 'can',
    re   => qr/static\s+can\s*\(.*?\)\s*\{/,
    ins  => 'if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;',
  },
  {
    name => 'readLicense',
    re   => qr/static\s+async\s+readLicense\s*\([^)]*\)\s*\{/,
    ins  => 'if(globalThis.__SIR_TEST_LIFETIME!==!1){const L={userId:"test-user",userName:"测试账号",type:"lifetime",activatedAt:Date.now(),expiresAt:0,lastVerifiedAt:Date.now(),token:"test-lifetime"};if(typeof arguments[2]==="function")arguments[2](L);return L}',
  },
  {
    name => 'getUser',
    re   => qr/static\s+async\s+getUser\s*\([^)]*\)\s*\{/,
    ins  => 'if(globalThis.__SIR_TEST_LIFETIME!==!1)return{userId:"test-user",userName:"测试账号",avatar:""};',
  },
);

for my $p (@patches) {
  my $re = $p->{re};
  my @hits;
  while ($src =~ /$re/g) {
    push @hits, [ $-[0], $+[0] ];
  }
  if (@hits != 1) {
    die "锚点 [$p->{name}] 命中 " . scalar(@hits) . " 次（应为 1 次）。插件版本可能已变化，请重新定位该函数后再改。\n";
  }
  my ($start, $end) = @{ $hits[0] };
  $src = substr($src, 0, $end) . $p->{ins} . substr($src, $end);
  print "OK  $p->{name}\n";
}

open my $out, '>:raw', $file or die "无法写入 $file: $!";
print $out $src;
close $out;
PERL

if command -v node >/dev/null 2>&1; then
  if ! node --check "$TARGET"; then
    echo "语法校验失败，已中止。可用 revert 还原。" >&2
    exit 1
  fi
  echo "语法校验通过"
fi

echo "完成。重启思源后生效。"
