module.exports = function AutoEgg(mod) {
    const cmd = mod.command || mod.require.command;

    const EGG_ID = 92126;

    let enabled = false;

    let contractOpen = false;
    let contractId = 0;

    let targetCount = 0;
    let completedCount = 0;

    let busy = false;
    let awaitingResult = false;

    let sessionId = 0;
    let seenFirstContract = false;

    let waitTimer = null;

    const delays = {
        insert: 60,
        transform: 140,
        confirm: 240
    };

    function msg(t) {
        cmd.message({t});
    }

    function clearWait() {
        if (waitTimer) {
            mod.clearTimeout(waitTimer);
            waitTimer = null;
        }
    }

    function reset() {
        busy = false;
        awaitingResult = false;
        contractOpen = false;
        contractId = 0;
        seenFirstContract = false;
        clearWait();
        sessionId++;
    }

    function stop(reason) {
        enabled = false;
        reset();
        if (reason) msg(reason);
    }

    function findEgg() {
        return mod.game.inventory.findInBag(EGG_ID);
    }

    function shouldStop() {
        return targetCount > 0 && completedCount >= targetCount;
    }

    function dbidToBuffer(dbid) {
        const buf = Buffer.alloc(8);
        buf.writeBigUInt64LE(BigInt(dbid));
        return buf;
    }

    function sendRaw(buffer) {
        const conn = mod.dispatch?.connection;
        if (conn?.sendServer) return conn.sendServer(buffer);
        if (conn?.sendClient) return conn.sendClient(buffer);
        if (conn?.send) return conn.send(buffer);
    }

    function makeInsertPacket(dbidBuf, nameBuf) {
        const buf = Buffer.alloc(38 + nameBuf.length);

        buf.writeUInt16LE(buf.length, 0);
        buf.writeUInt16LE(30152, 2);

        buf.writeUInt16LE(0x26, 4);
        buf.writeUInt16LE(0x15, 6);
        buf.writeUInt16LE(0, 8);

        dbidBuf.copy(buf, 10);
        buf.writeInt32LE(-1, 34);

        nameBuf.copy(buf, 38);

        return buf;
    }

    function waitForEgg(tries = 0) {
        clearWait();

        if (!enabled || !contractOpen) return;

        const egg = findEgg();

        if (egg) {
            doWork();
            return;
        }

        if (tries > 50) {
            stop('No eggs left');
            return;
        }

        waitTimer = mod.setTimeout(() => {
            waitForEgg(tries + 1);
        }, 100);
    }

    function doWork() {
        if (!enabled || busy || awaitingResult) return;
        if (!contractOpen || !contractId) return;

        if (shouldStop()) {
            stop(`Done. Painted: ${completedCount}`);
            return;
        }

        const egg = findEgg();

        if (!egg) {
            waitForEgg();
            return;
        }

        busy = true;

        const token = sessionId;
        const nameBuf = Buffer.from(mod.game.me.name + '\0', 'utf16le');

        const zeroDbid = Buffer.alloc(8);
        const realDbid = dbidToBuffer(egg.dbid);

        const insert1 = makeInsertPacket(zeroDbid, nameBuf);
        const insert2 = makeInsertPacket(realDbid, nameBuf);

        const transform = Buffer.alloc(24);
        transform.writeUInt16LE(24, 0);
        transform.writeUInt16LE(48132, 2);
        transform.writeUInt32LE(9, 4);
        transform.writeUInt32LE(0x0000e5be, 8);
        transform.writeUInt32LE(0x000167de, 12);
        realDbid.copy(transform, 16);

        const confirm = Buffer.alloc(16);
        confirm.writeUInt16LE(16, 0);
        confirm.writeUInt16LE(31400, 2);
        confirm.writeUInt32LE(9, 4);
        confirm.writeInt32LE(-17257, 8);
        confirm.writeUInt32LE(contractId, 12);

        sendRaw(insert1);

        mod.setTimeout(() => {
            if (token !== sessionId || !enabled) return;
            sendRaw(insert2);
        }, delays.insert);

        mod.setTimeout(() => {
            if (token !== sessionId || !enabled) return;
            sendRaw(transform);
        }, delays.transform);

        mod.setTimeout(() => {
            if (token !== sessionId || !enabled) return;

            sendRaw(confirm);

            awaitingResult = true;
            busy = false;
        }, delays.confirm);
    }

    // ===== COMMANDS =====

    cmd.add('eggauto', (arg) => {
        const val = String(arg || '').trim().toLowerCase();

        if (!val) {
            if (enabled) {
                stop('Stopped');
            } else {
                targetCount = 0;
                completedCount = 0;
                reset();
                enabled = true;
                msg('Enabled. Open dye.');
            }
            return;
        }

        if (val === 'off') {
            stop('Stopped');
            return;
        }

        const num = Number(val);

        if (num > 0) {
            targetCount = num;
            completedCount = 0;
            reset();
            enabled = true;
            msg(`Enabled. Limit: ${targetCount}`);
        }
    });

    // ===== CONTRACT =====

    mod.hook('S_REQUEST_CONTRACT', '*', { order: 1000 }, (event) => {
        if (!enabled || event.type !== 66) return;

        const prev = contractId;

        contractOpen = true;
        contractId = event.id;

        if (!seenFirstContract) {
            seenFirstContract = true;
            waitForEgg();
            return;
        }

        if (awaitingResult && event.id !== prev) {
            completedCount++;

            awaitingResult = false;
            busy = false;

            if (shouldStop()) {
                stop(`Done. Painted: ${completedCount}`);
                return;
            }

            waitForEgg();
            return;
        }

        if (!busy && !awaitingResult) {
            waitForEgg();
        }
    });

    mod.hook('S_CANCEL_CONTRACT', 1, { order: 1000 }, (event) => {
        if (event.id === contractId) {
            stop('Window closed');
        }
    });

    this.destructor = function () {
        clearWait();
        sessionId++;
    };
};