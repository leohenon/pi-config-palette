# pi-config-palette

[![npm](https://img.shields.io/npm/v/pi-config-palette?style=flat-square&logo=npm&logoColor=white&label=npm&color=8f561f)](https://www.npmjs.com/package/pi-config-palette)

![Config Palette running inside Pi with the Extensions tab open, sample on/off states, and a starred extension preview](assets/hero.svg)

Toggle skills, extensions, tools, and native MCP servers without leaving Pi.

## Install

Requires Pi `1.5.2+`.

```sh
pi install npm:pi-config-palette
```

In Pi, run `/reload`, then `/config-palette`. Press `?` for keys.

## How changes apply

**Toggles save immediately. Esc doesn’t undo them.**

- **Skills, extensions, and MCP:** If you changed any, Pi reloads once idle after you close the palette. For MCP, **ON** means enabled, not connected; check `/mcp` for status.
- **Tools:** No reload. Session choices override Global and survive resume, but don’t carry into new sessions. Toggles are preferences, **not security permissions**.

## Related

- [pi-skill-palette](https://github.com/nicobailon/pi-skill-palette) (`/skill`): Queue or pin skills.
- [pi-ppm](https://github.com/leohenon/ppm) (`/ppm`): Browse, install, update, and remove Pi packages.
