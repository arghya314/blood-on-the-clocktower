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
2. Select **Invite friends** and paste the room link into a private Discord channel or group chat. Each player opens the link in a separate browser or device and takes a seat. Anyone with the room invitation can join while seating is open.
3. Add the script your group is using. Select the characters for this game and deal them privately. Each player can reveal their own character. The Storyteller can privately message a player during the night and open nominations and votes during the day.
4. Enable the optional camera or microphone in the app when you want to join the call. If someone’s browser or network has trouble with media, your group can use a Discord voice/video channel alongside the tabletop. The Storyteller can add its channel link in **Table settings**.

GitHub Pages serves the app files. During play your Storyteller’s browser runs the table, and the other browsers connect over WebRTC. The app uses PeerJS Cloud for signaling. Free hosting and signaling depend on those services continuing to operate. A friend can join from a browser on another network when WebRTC can establish a connection. The optional group call shares media with the authenticated people who join that call. Use the private Storyteller messages for secret night information.

If a friend cannot connect, first check that the Storyteller has the room open. Try another browser or switch between Wi-Fi and mobile data. Some networks block direct WebRTC connections. A group with its own TURN relay can enter its address and credentials in **Connection settings** before reconnecting. These settings stay in that browser tab. Discord can carry video and voice separately if the tabletop connection works but media is unreliable. [PeerJS connection FAQ](https://peerjs.com/client/faq)

The publication contains application code, the original lobby illustration and the vendored PeerJS client. Live character assignments and players’ seat credentials are created in the browsers during play. The game room link is the one to send to your friends.
