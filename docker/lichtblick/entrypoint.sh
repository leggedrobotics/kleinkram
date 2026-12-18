#!/bin/sh
# Fills in the Kleinkram API address, which Lichtblick reads at build time,
# so one image serves every Kleinkram instance.
set -eu

: "${BACKEND_URL:?Set BACKEND_URL to the address of the Kleinkram API}"
case "$BACKEND_URL" in
    *'|'* | *'&'* | *'\'* | *' '*)
        echo "BACKEND_URL must not contain '|', '&', '\\' or spaces: $BACKEND_URL" >&2
        exit 1
        ;;
esac
api_url="${BACKEND_URL%/}/integrations/lichtblick"

grep -rl "__KLEINKRAM_LICHTBLICK_API_URL__" /src | while read -r file; do
    sed -i "s|__KLEINKRAM_LICHTBLICK_API_URL__|${api_url}|g" "$file"
done

# Lichtblick's own default layout, optionally bind-mounted by the operator.
mkdir -p /lichtblick
touch /lichtblick/default-layout.json
index_html=$(cat /src/index.html)
replace_pattern='/*LICHTBLICK_SUITE_DEFAULT_LAYOUT_PLACEHOLDER*/'
replace_value=$(cat /lichtblick/default-layout.json)
echo "${index_html/"$replace_pattern"/$replace_value}" > /src/index.html

exec "$@"
