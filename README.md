# Buzzboard

A quiz-board party game powered by a Google Sheet. Put the board on a TV or laptop; everyone buzzes in from their own phone. Play as individuals or teams.

## Play

1. Open the site and click **Host a game** on the screen everyone can see.
2. Paste your Google Sheet link and click **Load** (or use the sample game).
3. Pick **Individuals** or **Teams**.
4. Players scan the QR code (or open the site, tap **Join**, enter the 4-letter code) and type their name.
5. Click **Start the game**. Pick a tile, read the clue, press **Space** to open the buzzers. First phone in lights up; press **C** for correct or **W** for wrong.

Host keys: `Space` open buzzers, `C` correct, `W` wrong, `R` reveal answer, `P` peek at answer, `Esc` back to board.

Players without a phone: add them in setup and use the **Buzz** button on their score card.

## The sheet

Share it as **Anyone with the link can view**. One row per clue, first row is headings:

| Round | Category | Value | Clue | Answer | Wager |
|---|---|---|---|---|---|
| 1 | Space | 100 | This planet is the Red Planet | Mars | |
| 1 | Space | 200 | The closest star to Earth | The Sun | yes |
| Final | Inventions | | He patented the phonograph | Thomas Edison | |

- Only Category, Clue and Answer are required.
- Round `1`, `2`… each gets its own board. `Final` marks the final-round clue (phones wager, then type answers).
- Value blank → 100, 200, 300… (doubled in round 2).
- Wager `yes` → a wager tile for whoever has control (★ on their score card).

## How it works

Static site, no server. The host page fetches the sheet as CSV and holds all game state (saved in the browser, so a refresh resumes). Phones connect directly to the host with WebRTC via [PeerJS](https://peerjs.com) (its free public signalling server). Libraries are vendored in `lib/`.
