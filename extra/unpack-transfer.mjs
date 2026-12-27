/*
 * Unpacks the .tar.gz of a stack transfer, keeping modes and links (and owners, as root). Runs as a process of its own,
 * either next to Dockge or in the root helper container (backend/root-helper.ts), because it clears the umask.
 *
 * Usage: node unpack-transfer.mjs '{ "dir", "archive", "keepOwner", "ownFiles", "stagedDir", "uid", "gid" }'
 * With "uid" set, the folder itself, "ownFiles" in it and everything in "stagedDir" are given to that user.
 */
import fs from "fs";
import path from "path";
import process from "process";
import { extract } from "tar";

const { dir, archive, keepOwner, ownFiles, stagedDir, uid, gid } = JSON.parse(process.argv[2]);
const root = fs.realpathSync(dir);

/**
 * tar cuts the "/" off an absolute link and leaves out links that point outside the folder, since an archive could
 * otherwise write through them. Keep those aside and create them when every file is in place.
 */
const outsideLinks = [];

function pointsOutside(entryPath, target) {
    if (path.isAbsolute(target)) {
        return true;
    }
    const resolved = path.resolve(root, path.dirname(entryPath), target);
    return resolved !== root && !resolved.startsWith(root + path.sep);
}

function filter(entryPath, entry) {
    if (entry.type !== "SymbolicLink" || !pointsOutside(entryPath, entry.linkpath)) {
        return true;
    }
    outsideLinks.push({
        path: entryPath,
        target: entry.linkpath,
        uid: entry.uid,
        gid: entry.gid,
        mtime: entry.mtime,
    });
    return false;
}

function createOutsideLinks() {
    // Look up every place first, so no link can redirect another one
    const links = [];
    for (const link of outsideLinks) {
        const file = path.resolve(root, link.path);
        const staged = path.join(root, stagedDir);
        if (!file.startsWith(root + path.sep) || file === staged || file.startsWith(staged + path.sep)) {
            throw new Error(`Unsafe link in archive: ${link.path}`);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) {
            throw new Error(`Unsafe link in archive: ${link.path}`);
        }
        links.push({
            ...link,
            file,
        });
    }
    for (const link of links) {
        fs.symlinkSync(link.target, link.file);
        if (keepOwner && link.uid !== undefined && link.gid !== undefined) {
            fs.lchownSync(link.file, link.uid, link.gid);
        }
        if (link.mtime) {
            fs.lutimesSync(link.file, link.mtime, link.mtime);
        }
    }
}

function own(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat) {
        fs.lchownSync(file, uid, gid);
    }
    return stat;
}

function ownAll(file) {
    if (own(file)?.isDirectory()) {
        fs.readdirSync(file).forEach((name) => ownAll(path.join(file, name)));
    }
}

process.umask(0);
try {
    await extract({
        file: path.join(root, archive),
        cwd: root,
        preserveOwner: keepOwner,
        filter,
    });
    createOutsideLinks();
} catch (e) {
    process.stderr.write(e.message + "\n");
    process.exitCode = 1;
} finally {
    // Also after an error, so Dockge can clean up
    if (uid !== undefined) {
        own(root);
        ownFiles.forEach((name) => own(path.join(root, name)));
        ownAll(path.join(root, stagedDir));
    }
}
