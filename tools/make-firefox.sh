#!/usr/bin/env bash
#
# This script assumes a linux environment

set -e

echo "*** tieblock.firefox: Creating web store package"

BLDIR=dist/build
DES="$BLDIR"/tieblock.firefox
mkdir -p $DES
rm -rf $DES/*

echo "*** tieblock.firefox: Copying common files"
bash ./tools/copy-common-files.sh $DES

# Firefox-specific
echo "*** tieblock.firefox: Copying firefox-specific files"
cp platform/firefox/*.json $DES/
cp platform/firefox/*.js   $DES/js/

# Firefox store-specific
cp -R $DES/_locales/nb     $DES/_locales/no

# Firefox/webext-specific
rm $DES/img/icon_128.png

echo "*** tieblock.firefox: Generating meta..."
python3 tools/make-firefox-meta.py $DES/

if [ "$1" = all ]; then
    echo "*** tieblock.firefox: Creating package..."
    pushd $DES > /dev/null
    zip ../$(basename $DES).xpi -qr *
    popd > /dev/null
elif [ -n "$1" ]; then
    echo "*** tieblock.firefox: Creating versioned package..."
    pushd $DES > /dev/null
    zip ../$(basename $DES).xpi -qr *
    popd > /dev/null
    mv "$BLDIR"/tieblock.firefox.xpi "$BLDIR"/tieblock_"$1".firefox.xpi
fi

echo "*** tieblock.firefox: Package done."
