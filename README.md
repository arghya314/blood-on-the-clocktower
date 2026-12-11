# Blood on the Clocktower

**[Play Blood on the Clocktower](https://arghya314.github.io/blood-on-the-clocktower/)**

An unofficial browser tabletop for friends playing Blood on the Clocktower with a human Storyteller. Bring your own character names or script. The app deals private characters, seats players in clockwise order, passes private messages, and tracks days, nights, nominations and votes.

## Put it on GitHub Pages

You can do this once in a browser. GitHub Free supports Pages from a **public** repository. Everyone can visit the lobby at the same address, and each group creates its own room for game night.

1. **Unzip the download.** Open the extracted folder until you see the `docs` folder containing `index.html`. The folder also contains the game’s scripts, artwork, and a `vendor` subfolder.
2. **Create the repository.** Sign in to [GitHub](https://github.com/new). Name the repository `blood-on-the-clocktower`, choose **Public**, enable **Add a README**, and click **Create repository**.
3. **Upload the website.** In the new repository, select **Add file → Upload files**. Drag the entire extracted **docs folder** into the upload area. Commit the upload to the default branch. Check that the browser now shows **docs/index.html** and **docs/vendor/peerjs.min.js**. The supplied `.nojekyll` file can travel with the folder. If the browser omits it, you can add an empty file called `docs/.nojekyll` using **Add file → Create new file**.
4. **Turn on Pages.** Open **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**. Select the branch containing the upload (usually **main**) and the **/docs** folder. Click **Save**.
5. Return to **Settings → Pages** after GitHub finishes deploying. **Visit site** opens your lobby. With the name above, the address normally looks like `https://YOUR-USERNAME.github.io/blood-on-the-clocktower/`.

[GitHub file uploads](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file-to-a-repository) · [Configuring GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

### Publish from a terminal instead

Install [Node.js 22 or later](https://nodejs.org/en/download), [Git](https://git-scm.com/downloads) and the [GitHub CLI](https://cli.github.com/). On Windows, open the extracted folder in File Explorer and choose **Open in Terminal**. Run:

```sh
node scripts/publish.mjs
```

The launcher opens GitHub’s browser sign-in if needed, creates a public repository under your account, and enables Pages. If `blood-on-the-clocktower` is taken, it tries `blood-on-the-clocktower-2` and subsequent numbers. It prints your game address. An ignored local receipt lets you retry setup for the same repository if publication is interrupted.

## Start a game

1. The Storyteller opens the published lobby and chooses **Create table**. A laptop with a stable connection works well. Keep the Storyteller tab open and the computer awake for the whole session.
2. For friends joining from different networks, select **Use a free relay for live code joins** when creating the table. Send the six-character room code in Discord. Each player opens the lobby, chooses **Join with code**, enters the code and their name, and joins. Codes for new relay tables start with the digit `1`. Players can also open the link from **Invite friends**. Keep the code within your group while seating is open.
3. Add the script your group is using. Select the characters for this game and deal them privately. Each player can reveal their own character. The Storyteller can privately message a player during the night and open nominations and votes during the day.
4. Join your group’s Discord voice channel for audio or video. The Storyteller can add a Discord channel link or server invite during setup or in **Table settings**. Players can then select **Open Discord** at the table.

GitHub Pages serves the app files. The Storyteller’s browser runs the game. Direct tables use WebRTC with PeerJS Cloud signaling. Relay tables use the free, accountless Itty Sockets service to forward encrypted game updates. Live seats support character reveals, private messages, nominations and voting with either connection. An invite link includes the Storyteller’s identity fingerprint. Entering a code trusts the first Storyteller reached for that code and saves its fingerprint for reconnects. Relay availability depends on the service. [Itty Sockets](https://ittysockets.com/)

### If a player cannot join

For an existing table, refresh the original Storyteller tab and resume it. In **Controls**, select **Enable live code joins via relay** and share the existing room code. On the join form, a player with an older code can check **Use the free relay** before joining. If you previously added a manual Discord seat with that player’s name, remove the manual seat during Gathering before they join under that name. Removing a seat clears its character assignment, so deal or assign the character to the new live seat.

If the connection still fails, the Storyteller can choose **Add a player on Discord** while the table is gathering. Enter the player's name to open their private card link. After assigning or dealing characters, open the player's card link again and send the complete link in a Discord direct message. A card link contains `seat.html#seat=` and opens without a room code. It opens their character card on GitHub Pages, even when their browser cannot connect to yours. Anyone who receives the link can read that card. Send a fresh link after a character or status change. The player nominates and votes on your group call, and the Storyteller enters their choices. Connected players can keep using their live seats.

For a whole group playing this way, select **Seat everyone by group call** when creating the table. The Storyteller can manage the game without a live connection to the other browsers. Use your existing Discord voice or video call. The table and private cards require no additional account.

For groups that already have their own TURN relay, **How to play → Connection settings** accepts its address and credentials for live game updates. These settings stay in that browser tab. [PeerJS connection FAQ](https://peerjs.com/client/faq)

The publication contains application code, the original lobby illustration and the vendored PeerJS client. Live character assignments and players’ seat credentials are created in the browsers during play. The game room link is the one to send to your friends.
