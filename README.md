# Pirate RP Discord Bot — "L'Âge de la Piraterie"

Discord bot that runs a French-language pirate roleplay server set in 1717. Players manage characters, ships and colonies, trade on NPC markets and fight naval and land battles, while game masters (MJ) moderate the world.

> The bot's interface and game content are in French.

## Features

- **Characters** (`/personnage`): character sheets rendered as images, stat rolls, salary, gold transfers, crew management, duels
- **Ships** (`/navire`): ship sheets, arming, repairs, sails, recruitment, ship trading
- **Colonies** (`/colonie`): buildings with upgrade levels, resources, governors
- **Battles**: naval battles on a battle map, land battles and colony sieges, one-on-one duels
- **Economy** (`/marche`): NPC markets with buy/sell prices, shortage/surplus events, loot
- **Turn system** (`/tour`): in-game time advanced by game masters
- **Server management**: captcha verification for new members, tickets, character registry, reservations, rumours
- Most actions are **buttons on the character/ship sheets** rather than separate commands

## Tech stack

- Node.js, [discord.js](https://discord.js.org/) v14 (slash commands, buttons, embeds)
- MongoDB with Mongoose (13 data models)
- @napi-rs/canvas for image rendering of sheets and battle maps
- Node's built-in test runner

## Security

- **Secrets out of the code**: the Discord token and MongoDB URI are loaded from a `.env` file, which is excluded by `.gitignore`. `.env.example` lists every variable with empty values.
- **Role checks by ID, not by name**: game-master permissions check the role ID from `.env` (`utils/permissions.js`). A renamed role, or a new role created with the same name, cannot bypass or break the checks. Outside a server (direct messages), nobody is treated as a game master.
- **Captcha on join**: new members must enter a 6-character code in a private channel within 3 minutes, or they are removed. Pending verifications are stored in MongoDB and restored after a restart.
- **Bounded inputs**: numeric and text options of slash commands have min/max limits set in their definitions.

## Project structure

```
commands/   slash commands and their button handlers
models/     Mongoose schemas (characters, ships, colonies, battles, markets...)
utils/      shared logic (permissions, combat, image cards, markets)
config/     game data (ranks, ship types, buildings)
tests/      automated tests
index.js    entry point and interaction routing
```

## Getting started

```bash
npm install
cp .env.example .env   # then fill in the token, MongoDB URI and server IDs
npm start
```

Run the tests:

```bash
npm test
```

## License

MIT
