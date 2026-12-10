# Getting Pell onto GitHub

The project is already committed to a local git repo on this VM (`node_modules` excluded).
The VM has a push key ready. You just need to create the repo and allow the key.

## 1. Create an empty repo

Go to: https://github.com/new

- Repository name: `pell-character` (or anything you like)
- Visibility: **Public** if you want the free GitHub Pages viewer link (step 4).
  Private repos need a paid plan for Pages.
- Leave **"Add a README"**, **.gitignore** and **license** all unchecked. The repo must be empty.
- Click **Create repository**.

## 2. Add the VM's deploy key

In the new repo: **Settings → Deploy keys → Add deploy key**

- Title:

```
pell-vm
```

- Key (paste the whole line):

```
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEtg0rdckaokMHHDR2/EeT0lyps/y6J+Z1ZucCCSV++L pell-vm-deploy
```

- Tick **Allow write access**
- Click **Add key**

This key only works for this one repo. It does not give access to your account.
You can delete it from the same page once the push is done.

## 3. Push

Give Claude the repo's SSH address (green **Code** button → **SSH** tab). It looks like:

```
git@github.com:YOUR-USERNAME/pell-character.git
```

Or run it yourself in the Claude prompt (replace YOUR-USERNAME and the repo name):

```
! cd /workshop/pell-character && git remote add origin git@github.com:YOUR-USERNAME/pell-character.git && GIT_SSH_COMMAND="ssh -i ~/.ssh/pell_deploy -o IdentitiesOnly=yes" git push -u origin main
```

## 4. Turn on the browser viewer (GitHub Pages)

In the repo: **Settings → Pages**

- Source: **Deploy from a branch**
- Branch: `main`, folder `/ (root)` → **Save**

After 1–2 minutes the model is viewable at:

```
https://YOUR-USERNAME.github.io/pell-character/viewer/
```

Drag to rotate, scroll to zoom, buttons switch poses.

## Alternative: view without GitHub Pages

Download `out/pell_meshopt.glb` from the repo and drag it onto:

```
https://gltf-viewer.donmccurdy.com
```

It runs in your browser only. Nothing is uploaded.

## Backup archive

There is also a full archive on the VM, not included in the repo:
`/workshop/pell-character-backup.tar.gz` (48 MB).
SHA-256: `51adfa9fffc530e66a6ea62dcfc971d1b1929a528f10ee0ef83c86d4f6a4b943`
