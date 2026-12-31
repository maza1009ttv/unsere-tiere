#!/bin/sh
# Symbol, Startbild und Versionsnummer ins erzeugte Android-Projekt übernehmen
set -e
for f in android/app/src/main/res/drawable-*/splash.png; do cp native/res/drawable/splash.png "$f"; done
cp -r native/res/. android/app/src/main/res/
sed -i "s/versionCode 1\$/versionCode $1/; s/versionName \"1.0\"/versionName \"1.$1\"/" android/app/build.gradle
grep version android/app/build.gradle
