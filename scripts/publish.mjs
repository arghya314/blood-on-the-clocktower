// Creates a new public repository for this release and publishes its docs/ directory.
import {spawnSync} from 'node:child_process';
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const recordPath = join(root, '.blood-on-the-clocktower-publish.json');
const gitHub = 'github.com';

function run(program, args, {cwd = root, interactive = false, fail = true, input} = {}) {
  const result = spawnSync(program, args, {
    cwd, encoding: 'utf8', shell: false, input, stdio: interactive ? 'inherit' : 'pipe',
    env: {...process.env, GH_HOST: gitHub},
  });
  if (result.error?.code === 'ENOENT') throw new Error('Install ' + program + ' and reopen this terminal.');
  if (result.error) throw result.error;
  if (fail && result.status !== 0) {
    throw new Error(result.stderr?.trim() || program + ' could not finish the requested step.');
  }
  return {ok: result.status === 0, output: result.stdout?.trim() || '', error: result.stderr?.trim() || ''};
}

async function copySource(stage) {
  const files = ['README.md', '.gitignore', 'package.json', 'scripts/publish.mjs'];
  // The static distribution has only source, artwork, and a vendored library.
  // Runtime sessions live in players' browsers. Never copy an entire working tree.
  for (const [folder, accepts] of [
    ['docs', /^(?:[A-Za-z][\w-]*\.(?:html|css|js|mjs|webp|svg)|\.nojekyll)$/],
    ['docs/vendor', /^(?:peerjs\.min\.js|peerjs-LICENSE\.txt)$/],
    ['tests', /^[\w.-]+\.test\.mjs$/],
  ]) {
    const entries = await readdir(join(root, folder), {withFileTypes: true}).catch(error => {
      if (folder === 'tests' && error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of entries) if (file.isFile() && accepts.test(file.name)) files.push(join(folder, file.name));
  }
  for (const file of files) {
    const source = join(root, file);
    if (!(await lstat(source)).isFile()) throw new Error('Expected a regular release file at ' + file);
    await mkdir(dirname(join(stage, file)), {recursive: true});
    await cp(source, join(stage, file));
  }
}

// A local publication receipt records the immutable GitHub repository ID and
// initial commit. Retrying can finish Pages setup without touching other repos.
async function getReceipt() {
  try { return JSON.parse(await readFile(recordPath, 'utf8')); }
  catch (error) {if (error.code === 'ENOENT') return null; throw error;}
}
function api(path, args = []) {
  return run('gh', ['api','--hostname',gitHub,path,...args]);
}
async function createRepository(login) {
  for (let i = 1; i <= 100; i++) {
    const name = i === 1 ? 'blood-on-the-clocktower' : 'blood-on-the-clocktower-' + i;
    const repo = login + '/' + name;
    const created = run('gh', ['repo','create',repo,'--public','--description','An unofficial Blood on the Clocktower tabletop for friends.'], {fail: false});
    if (created.ok) return {repo, id: api('repos/' + repo,['--jq','.id']).output};
    if (!/already exists|already taken|name has already been taken/i.test(created.error)) {
      throw new Error(created.error || 'GitHub could not create a new repository.');
    }
  }
  throw new Error('Each of the first 100 repository names is taken. Use the browser upload steps in README.md.');
}
function pagesApi(repo) {return 'repos/' + repo + '/pages';}
async function main() {
  for (const command of ['git','gh']) run(command,['--version']);
  if (!run('gh',['auth','status','--hostname',gitHub],{fail:false}).ok) {
    run('gh',['auth','login','--hostname',gitHub,'--web','--git-protocol','https'],{interactive:true});
  }
  const login = api('user',['--jq','.login']).output;
  let receipt = await getReceipt();
  let stage;
  try {
    if (!receipt) {
      stage = await mkdtemp(join(tmpdir(), 'blood-on-the-clocktower-release-'));
      await copySource(stage);
      const git = (...args) => run('git',args,{cwd:stage});
      git('init','--initial-branch=main');
      git('add','--all');
      git('-c','user.name=' + login,'-c','user.email=' + login + '@users.noreply.github.com',
        '-c','commit.gpgsign=false','commit','-m','Publish Blood on the Clocktower tabletop');
      const created = await createRepository(login);
      receipt = {...created, commit:git('rev-parse','HEAD').output};
      // Preserve the checkout until GitHub has received the commit.
      receipt.stage = stage;
      await writeFile(recordPath, JSON.stringify(receipt), {mode:0o600, flag:'wx'});
    }
    const {repo,id,commit} = receipt;
    if (typeof repo !== 'string' || !repo.startsWith(login + '/') || !/^[\w-]+\/blood-on-the-clocktower(?:-\d+)?$/.test(repo) ||
        !/^[a-f\d]{40}$/.test(commit) || !/^\d+$/.test(String(id))) {
      throw new Error('The publication receipt does not match this GitHub account and release.');
    }
    const info = JSON.parse(api('repos/' + repo).output);
    if (String(info.id) !== String(id) || info.private || info.full_name.toLowerCase() !== repo.toLowerCase()) {
      throw new Error('The saved repository identity or visibility changed. Open GitHub Settings → Pages to review it.');
    }
    console.log('GitHub repository: https://github.com/' + repo);
    const remoteHead = run('gh',['api','--hostname',gitHub,'repos/' + repo + '/git/ref/heads/main','--jq','.object.sha'],{fail:false});
    if (!remoteHead.ok) {
      if (!/HTTP (404|409)/.test(remoteHead.error)) throw new Error(remoteHead.error || 'Could not verify the main branch.');
      if (!receipt.stage || run('git',['rev-parse','HEAD'],{cwd:receipt.stage}).output !== commit) {
        throw new Error('The staged checkout is unavailable. Upload docs/ to this repository using the README instructions.');
      }
      // Set the credential helper for this command only.
      run('git',['-c','credential.helper=','-c','credential.helper=!gh auth git-credential',
        'push','https://github.com/' + repo + '.git','HEAD:refs/heads/main'],{cwd:receipt.stage});
    } else if (remoteHead.output !== commit) {
      throw new Error('The main branch has changed since this release. Manage it in GitHub Settings → Pages.');
    }
    if (receipt.stage) {
      // Remove only the checkout made by this run. A stored path is never a deletion target.
      if (stage && stage === receipt.stage) await rm(stage,{recursive:true,force:true});
      delete receipt.stage;
      await writeFile(recordPath, JSON.stringify(receipt), {mode:0o600});
    }
    const endpoint = pagesApi(repo);
    const current = run('gh',['api','--hostname',gitHub,endpoint],{fail:false});
    let pages;
    if (current.ok) {
      pages = JSON.parse(current.output);
      if (pages.source?.branch !== 'main' || pages.source?.path !== '/docs') {
        throw new Error('A different Pages source is already configured. Review it under Settings → Pages.');
      }
    } else {
      if (!/HTTP 404/.test(current.error)) throw new Error(current.error || 'Could not read the Pages settings.');
      pages = JSON.parse(run('gh',['api','--hostname',gitHub,'--method','POST',endpoint,'--input','-'],{
        input:JSON.stringify({source:{branch:'main',path:'/docs'}}),
      }).output);
    }
    console.log('Game address: ' + pages.html_url);
    console.log('GitHub can take a few minutes to publish. Check https://github.com/' + repo + '/settings/pages');
  } catch (error) {
    if (stage && !receipt) await rm(stage,{recursive:true,force:true});
    throw error;
  }
}
main().catch(error => {console.error(error.message); process.exitCode = 1;});
