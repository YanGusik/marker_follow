# Marker Ripple

A small panel for Premiere Pro that moves your sequence markers together
with your clips, including when you use **Track Select Forward**.

I leave a lot of markers on the timeline, and every time I grabbed everything
with Track Select Forward and moved it, the markers stayed where they were.
Fixing them by hand got old pretty fast, so here we are.

![demo](demo.gif)

## What it does

Select clips with Track Select Forward (A), drag them, and the markers above
them move by the same amount. It works with a regular move of one or more
clips too.

Undo takes two steps: the first Ctrl+Z puts the markers back, the second one
puts the clip back.

## Install

You need Premiere Pro 25.6 or newer. I use it on 25.6.4.

**With Creative Cloud:** download the `.ccx` from [Releases](https://github.com/YanGusik/marker_ripple/releases/download/0.3.0/Marker.Ripple-0.3.0.ccx) and double-click it.

**Without it (Windows):** copy `manifest.json`, `index.html` and `main.js` into

    %APPDATA%\Adobe\UXP\Plugins\External\com.example.markerripple_0.3.0

Restart Premiere, then open Window > UXP Plugins > Marker Ripple. You can close the panel after that.

## Things it can't do yet

- If another clip under the marker stays in place (a long music track, for example), the marker stays too.
- Ripple delete and inserts are left to Premiere. Keep Markers > Ripple Sequence Markers turned on and the two work together.
- Identical copies of a clip are told apart by selection, so in rare cases the wrong markers may move.

It changes markers in your project, so save a copy before you try it on something important.
