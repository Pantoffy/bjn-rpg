const { Client } = require('discord.js-selfbot-v13');
const { spawn } = require('child_process');
const fs = require('fs');
const https = require('https');
const http = require('http');
const readline = require('readline');

const client = new Client();

const config = {
    allowedGuildId: '614468295763951627',
    allowedChannelId: '854923419238006825',
    futureSourceId: '555955826880413696',
    epicRpgBotId: '555955826880413696',
    token: 'token',
    terminateOnGuard: false,
    minutesPerTc: 12,
    useFutureMessageMinutes: false,
    spamCommands: [
        { key: 'hunt', aliases: ['h'], command: 'rpg hunt h t', minFutureMinutes: 0, enabled: true },
        { key: 'greenhouse', aliases: ['greenhouse'], command: 'rpg greenhouse blindfolded', minFutureMinutes: 5, enabled: true }
    ]
};

let manualPaused = false;
let guardPaused = false;
let spamRunning = false;
let activeSpamAmount = 0;
let selectedCommands = [];
let lastSpamConfig = null;
let currentLoopId = 0;

function resetActiveSpamState() {
    spamRunning = false;
    currentLoopId += 1;
    activeSpamAmount = 0;
    selectedCommands = [];
}

function isPaused() {
    return manualPaused || guardPaused;
}

function log(message) {
    const ts = new Date().toLocaleString();
    console.log(`[${ts}] ${message}`);
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function terminateNow(reason) {
    log(`TERMINATE: ${reason}`);
    process.exit(0);
}

function normalizeText(text) {
    return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractMessageText(message) {
    const parts = [message?.content || ''];

    for (const embed of Array.isArray(message?.embeds) ? message.embeds : []) {
        parts.push(
            embed?.title || '',
            embed?.description || '',
            embed?.author?.name || '',
            embed?.footer?.text || '',
            ...(Array.isArray(embed?.fields)
                ? embed.fields.flatMap((field) => [field?.name || '', field?.value || ''])
                : [])
        );
    }

    return parts.join(' ');
}

function parseFutureMinutes(rawText) {
    const text = normalizeText(rawText);
    const match = text.match(/(\d[\d,.]*)\s*(minutes?|minute|min|m|hours?|hour|hrs?|hr|h)\s+ahead/i);
    if (!match) return null;

    const quantity = Number(String(match[1]).replace(/,/g, ''));
    if (!Number.isFinite(quantity) || quantity <= 0) return null;

    const unit = normalizeText(match[2]);
    return unit.startsWith('h') ? quantity * 60 : quantity;
}

// ─── Captcha Helpers ─────────────────────────────────────────────────────────

function downloadImage(url, destPath) {
    return new Promise((resolve, reject) => {
        const protocol = url.startsWith('https') ? https : http;
        const file = fs.createWriteStream(destPath);
        protocol.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                file.close();
                return downloadImage(res.headers.location, destPath).then(resolve).catch(reject);
            }
            res.pipe(file);
            file.on('finish', () => file.close(resolve));
        }).on('error', (err) => {
            fs.unlink(destPath, () => {});
            reject(err);
        });
    });
}

function runPythonSolver() {
    return new Promise((resolve, reject) => {
        const py = spawn('python', ['captcha.py']);

        let output = '';
        let error = '';

        py.stdout.on('data', (data) => { output += data.toString(); });
        py.stderr.on('data', (data) => { error += data.toString(); });

        py.on('close', (code) => {
            if (code !== 0) return reject(new Error(`Python exited ${code}: ${error}`));
            try {
                const result = JSON.parse(output.trim());
                if (!Array.isArray(result.answers) || result.answers.length === 0) {
                    return reject(new Error('Python returned empty answers'));
                }
                resolve(result.answers);
            } catch (e) {
                reject(new Error(`JSON parse error: ${output}`));
            }
        });
    });
}

function getImageUrlFromMessage(msg) {
    if (!msg) return null;
    if (msg.embeds?.[0]?.image?.url) return msg.embeds[0].image.url;
    if (msg.embeds?.[0]?.thumbnail?.url) return msg.embeds[0].thumbnail.url;
    if (msg.attachments?.first()?.url) return msg.attachments.first().url;
    
    const textToSearch = `${msg.content || ''} ${msg.embeds?.[0]?.description || ''}`;
    const imgRegex = /(https?:\/\/[^\s]+(?:\.png|\.jpg|\.jpeg|\.gif)[^\s]*)/i;
    const match = textToSearch.match(imgRegex);
    if (match) return match[1];

    return null;
}

async function handleCaptcha(triggerMessage) {
    let imageUrl = getImageUrlFromMessage(triggerMessage);

    if (!imageUrl) {
        log('Image not found in button message. Fetching channel history to find Guard Image...');
        try {
            const fetchedMessages = await triggerMessage.channel.messages.fetch({ limit: 5 });
            for (const [_, msg] of fetchedMessages) {
                if (msg.author?.id === config.epicRpgBotId) {
                    const potentialUrl = getImageUrlFromMessage(msg);
                    if (potentialUrl && (msg.content.includes('EPIC GUARD') || potentialUrl.includes('epic_guard'))) {
                        imageUrl = potentialUrl;
                        log(`Successfully found captcha image from history message!`);
                        break;
                    }
                }
            }
        } catch (err) {
            log(`Failed to fetch message history: ${err.message}`);
        }
    }

    if (!imageUrl) {
        log('CRITICAL: Captcha image NOT found anywhere. Skipping solve.');
        return;
    }

    try {
        log(`Downloading captcha image from: ${imageUrl}`);
        await downloadImage(imageUrl, 'captcha.png');
        log('Captcha image downloaded. Running Python solver...');

        const answers = await runPythonSolver(); 
        log(`Solver answers from AI: ${answers.join(', ')}`);

        let clicked = false;
        if (triggerMessage.components && triggerMessage.components.length > 0) {
            const aiAnswerClean = answers[0].toLowerCase().replace(/[^a-z0-9]/g, '');
            log(`Cleaned AI Answer for matching: "${aiAnswerClean}"`);

            for (const row of triggerMessage.components) {
                for (const component of row.components) {
                    const targetId = component.custom_id || '';
                    const targetLabel = component.label || '';
                    
                    const cleanBtnId = targetId.replace(/^(jail_protest_|epic_guard_|guard_)/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');
                    const cleanBtnLabel = targetLabel.toLowerCase().replace(/[^a-z0-9]/g, '');

                    log(`Checking button -> ID: "${cleanBtnId}" | Label: "${cleanBtnLabel}"`);

                    if (cleanBtnId === aiAnswerClean || cleanBtnLabel === aiAnswerClean || cleanBtnId.includes(aiAnswerClean) || aiAnswerClean.includes(cleanBtnId)) {
                        log(`Found matching button [${component.label || component.custom_id}]. Clicking...`);
                        if (typeof component.click === 'function') {
                            await component.click(triggerMessage);
                            clicked = true;
                            break;
                        }
                    }
                }
                if (clicked) break;
            }
        }

        if (!clicked) {
            log(`[WARNING] Button not found/clicked. Falling back to text answer: ${answers[0]}`);
            await triggerMessage.channel.send(answers[0]);
        } else {
            log('Successfully clicked the captcha button!');
        }
        
        log('Captcha handling sequence completed.');

        if (guardPaused) {
            guardPaused = false;
            log('EPIC GUARD solved successfully -> Auto-resuming bot loop...');
            await delay(1500); 
            await resumeLastSpamLoop('auto-resume after captcha solved');
        }

    } catch (err) {
        log(`Captcha solve process failed entirely: ${err.message}`);
        log('Attempting emergency response: sending text fallback...');
        await triggerMessage.channel.send('coin'); 
    }
}

// ─── Spam Loop ────────────────────────────────────────────────────────────────

function getSpamCommandEntries() {
    return config.spamCommands
        .filter((entry) => entry?.enabled !== false && entry?.key && entry?.command)
        .map((entry) => ({
            key: normalizeText(entry.key),
            aliases: Array.isArray(entry.aliases) ? entry.aliases.map(normalizeText) : [],
            command: String(entry.command).trim(),
            minFutureMinutes: Number.isFinite(Number(entry.minFutureMinutes))
                ? Number(entry.minFutureMinutes)
                : 0
        }));
}

function resolveSpamCommandKey(rawKey) {
    const key = normalizeText(rawKey);
    return getSpamCommandEntries().find((entry) => entry.key === key || entry.aliases.includes(key)) || null;
}

function listSpamCommandKeys() {
    return getSpamCommandEntries()
        .map((entry) => entry.aliases.length > 0 ? `${entry.key}(${entry.aliases.join(',')})` : entry.key)
        .join(', ');
}

function getRunnableSpamCommands(minutes, selectedKeys = []) {
    const selected = selectedKeys.length > 0
        ? selectedKeys.map(resolveSpamCommandKey).filter(Boolean)
        : getSpamCommandEntries();

    return selected
        .filter((entry) => minutes >= entry.minFutureMinutes)
        .map((entry) => entry.command);
}

function estimateFutureMinutes(tcAmount) {
    const minutesPerTc = Number(config.minutesPerTc);
    if (!Number.isFinite(minutesPerTc) || minutesPerTc <= 0) return 0;
    return Math.floor(tcAmount * minutesPerTc);
}

async function sendCommandWithDelay(channel, command, loopId) {
    if (!spamRunning || isPaused() || loopId !== currentLoopId) return false;

    await channel.send(command);
    log(`Sent: ${command}`);
    const waitUntil = Date.now() + 2000;
    while (spamRunning && !isPaused() && loopId === currentLoopId && Date.now() < waitUntil) {
        const remaining = waitUntil - Date.now();
        await delay(Math.min(250, remaining));
    }

    if (!spamRunning || isPaused() || loopId !== currentLoopId) return false;
    return true;
}

async function waitFutureTravelMessage(channel, loopId, timeoutMs = 1000) {
    const filter = (msg) => {
        if (!spamRunning || isPaused() || loopId !== currentLoopId) return false;
        if (msg.channel?.id !== channel.id) return false;
        if (msg.author?.id !== config.futureSourceId) return false;
        const text = normalizeText(extractMessageText(msg));
        return text.includes('has traveled to the future');
    };

    try {
        const collected = await channel.awaitMessages({ filter, max: 1, time: timeoutMs });
        return collected.first() || null;
    } catch (error) {
        return null;
    }
}

async function runSpamTcLoop(channel, amount, commandKeys = []) {
    if (spamRunning) {
        log('Spam loop is already running.');
        return;
    }

    spamRunning = true;
    manualPaused = false;
    const loopId = ++currentLoopId;
    activeSpamAmount = amount;
    selectedCommands = commandKeys.length > 0 ? commandKeys : [];
    lastSpamConfig = {
        channelId: channel.id,
        amount: activeSpamAmount,
        commands: [...selectedCommands]
    };

    const cmdDisplay = selectedCommands.length > 0
        ? ` -> ${selectedCommands.join(' -> ')}`
        : ' (auto from spamCommands table)';
    log(`Start spam loop with ${amount} tc each cycle${cmdDisplay}`);

    while (spamRunning && loopId === currentLoopId) {
        if (isPaused()) {
            await delay(1000);
            continue;
        }

        const sentUse = await sendCommandWithDelay(channel, `rpg use tc ${activeSpamAmount}`, loopId);
        if (!sentUse) break;

        let minutes = estimateFutureMinutes(activeSpamAmount);
        let minutesSource = `${activeSpamAmount} tc * ${config.minutesPerTc}m`;

        if (config.useFutureMessageMinutes) {
            const futureMessage = await waitFutureTravelMessage(channel, loopId, 45000);
            if (!spamRunning) break;
            if (isPaused()) continue;

            if (futureMessage) {
                const parsedMinutes = parseFutureMinutes(extractMessageText(futureMessage));
                if (Number.isFinite(parsedMinutes) && parsedMinutes > 0) {
                    minutes = parsedMinutes;
                    minutesSource = 'future message';
                } else {
                    log('Future travel message found but minutes could not be parsed, using tc estimate.');
                }
            } else {
                log('No future travel message received in time, using tc estimate.');
            }
        }

        const commands = getRunnableSpamCommands(minutes, selectedCommands);
        if (commands.length === 0) {
            const selectedText = selectedCommands.length > 0 ? selectedCommands.join(', ') : 'auto';
            log(`Future travel: ${minutes}m -> no runnable commands for ${selectedText}.`);
            continue;
        }
        log(`Future travel: ${minutes}m (${minutesSource}) -> ${commands.join(' | ')}`);

        for (const command of commands) {
            const ok = await sendCommandWithDelay(channel, command, loopId);
            if (!ok) break;
        }
    }

    spamRunning = false;
    activeSpamAmount = 0;
    log('Spam loop stopped.');
}

async function resumeLastSpamLoop(reason) {
    if (manualPaused || spamRunning || !lastSpamConfig?.channelId) return;

    try {
        const channel = await client.channels.fetch(lastSpamConfig.channelId);
        if (channel && typeof channel.send === 'function') {
            runSpamTcLoop(
                channel,
                lastSpamConfig.amount,
                Array.isArray(lastSpamConfig.commands) ? lastSpamConfig.commands : []
            ).catch((error) => {
                spamRunning = false;
                activeSpamAmount = 0;
                log(`Spam loop error: ${error.message}`);
            });
            log(`Auto-resumed previous spam loop${reason ? ` after ${reason}` : ''}.`);
        }
    } catch (error) {
        log(`Cannot auto-resume spam loop: ${error.message}`);
    }
}

// ─── Terminal Input Listener ─────────────────────────────────────────────────

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

function startTerminalInput() {
    rl.question('', async (inputText) => {
        const trimmedText = inputText.trim();
        
        if (trimmedText) {
            try {
                const channel = await client.channels.fetch(config.allowedChannelId);
                if (channel && typeof channel.send === 'function') {
                    await channel.send(trimmedText);
                    log(`[Terminal] Đã gửi tin nhắn: "${trimmedText}"`);
                } else {
                    log('[Terminal] Không tìm thấy channel hoặc không thể gửi tin.');
                }
            } catch (err) {
                log(`[Terminal] Lỗi khi gửi tin: ${err.message}`);
            }
        }
        startTerminalInput();
    });
}

// ─── Events ───────────────────────────────────────────────────────────────────

client.on('ready', () => {
    const envToken = String(process.env.DISCORD_TOKEN || '').trim();
    if (envToken && envToken !== config.token) {
        log('DISCORD_TOKEN khong hop le. Chi chap nhan token duoc cau hinh san.');
        process.exit(1);
    }

    log(`${client.user.username} is ready.`);
    log('Commands:');
    log('  spam <amount> tc                  - auto run enabled spamCommands by tc minutes');
    log('  spam <amount> tc hunt             - only selected command keys, still checked by time');
    log('  spam <amount> tc hunt/adv/ultr    - selected command keys split by / or space');
    log(`  available command keys            - ${listSpamCommandKeys()}`);
    log('  pause                             - pause bot');
    log('  resume                            - resume bot');
    
    log('⌨️  Hệ thống chat qua Terminal đã sẵn sàng! Bạn có thể gõ vào đây rồi ấn Enter để chat.');
    startTerminalInput();
});

client.on('messageCreate', async (message) => {
    if (message.guild?.id !== config.allowedGuildId || message.channel?.id !== config.allowedChannelId) {
        return;
    }

    // ── Messages NOT from self ──
    if (message.author?.id !== client.user.id) {
        const guardText = normalizeText(extractMessageText(message));

        const isGuardCheck =
            (guardText.includes('epic guard: stop there') &&
                guardText.includes('we have to check you are actually playing')) ||
            guardText.includes('select the item of the image above') ||
            guardText.includes('respond with the item name') ||
            guardText.includes('is now in the jail') ||
            guardText.includes('get in the car');

        if (isGuardCheck) {
            if (!guardPaused) {
                log('EPIC GUARD/JAIL detected.');
            }
            guardPaused = true;

            if (spamRunning) {
                resetActiveSpamState();
                log('Active spam loop stopped by EPIC GUARD/JAIL.');
            }

            const isCaptchaGuard =
                guardText.includes('select the item of the image above') ||
                guardText.includes('respond with the item name');

            if (isCaptchaGuard) {
                await handleCaptcha(message);
            }

            if (config.terminateOnGuard) {
                terminateNow('EPIC GUARD/JAIL detected');
            }
            return;
        }

        const isGuardRelease =
            (guardText.includes('epic guard: fine, i will let you go') &&
                guardText.includes('be careful next time')) ||
            guardText.includes('i solemnly swear that i am up to no good') ||
            guardText.includes('you are free now') ||
            guardText.includes('sentence is over') ||
            guardText.includes('released from jail');

        if (isGuardRelease) {
            if (guardPaused) {
                guardPaused = false;
                log('EPIC GUARD/JAIL released by system -> bot resumed.');
                await resumeLastSpamLoop('guard/jail release');
            }
            return;
        }

        return;
    }

    // ── Messages from self ──
    const content = normalizeText(message.content);

    if (content === 'pause') {
        manualPaused = true;
        resetActiveSpamState();
        await message.delete().catch(() => {});
        await message.channel.send('Bot paused').catch(() => {});
        log('Paused by user command.');
        return;
    }

    if (content === 'resume') {
        manualPaused = false;
        guardPaused = false;
        await message.delete().catch(() => {});
        await message.channel.send('Bot resumed').catch(() => {});
        log('Resumed by user command.');
        await resumeLastSpamLoop('manual resume');
        return;
    }

    const spamWithCmdsMatch = content.match(/^spam\s+(\d+)\s+tc\s+(.+)$/i);
    if (spamWithCmdsMatch) {
        const amount = Number(spamWithCmdsMatch[1]);
        const cmdString = spamWithCmdsMatch[2].toLowerCase().trim();
        await message.delete().catch(() => {});

        if (!Number.isFinite(amount) || amount <= 0) {
            await message.channel.send(`Invalid amount. Use: spam <amount> tc [${listSpamCommandKeys()}]`).catch(() => {});
            return;
        }

        const selectedKeys = [];
        const parts = cmdString.split(/[\s\/]+/).filter(p => p.length > 0);

        for (const part of parts) {
            const entry = resolveSpamCommandKey(part);
            if (entry) {
                selectedKeys.push(entry.key);
            } else {
                await message.channel.send(`Unknown command: ${part}. Valid: ${listSpamCommandKeys()}`).catch(() => {});
                return;
            }
        }

        if (selectedKeys.length === 0) {
            await message.channel.send(`Please specify: ${listSpamCommandKeys()}`).catch(() => {});
            return;
        }

        runSpamTcLoop(message.channel, amount, selectedKeys).catch((error) => {
            spamRunning = false;
            activeSpamAmount = 0;
            log(`Spam loop error: ${error.message}`);
        });
        return;
    }

    const spamMatch = content.match(/^spam\s+(\d+)\s+tc$/i);
    if (spamMatch) {
        const amount = Number(spamMatch[1]);
        await message.delete().catch(() => {});

        if (!Number.isFinite(amount) || amount <= 0) {
            await message.channel.send('Invalid amount. Use: spam <amount> tc').catch(() => {});
            return;
        }

        runSpamTcLoop(message.channel, amount).catch((error) => {
            spamRunning = false;
            activeSpamAmount = 0;
            log(`Spam loop error: ${error.message}`);
        });
    }
});

client.login(config.token);