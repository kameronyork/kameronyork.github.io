const gospelBuddySiteRoot = new URL('../../', document.currentScript.src);

document.addEventListener("DOMContentLoaded", function() {
    const MIN_QUOTE_PERCENTAGE = 20; // Minimum percentage for a verse to be counted

    async function fetchJSON() {
        const now = new Date();
        const month = now.getMonth();
        let year = now.getFullYear() - (month < 3 ? 1 : 0);
        let season = month >= 3 && month < 9 ? 'apr' : 'oct';

        // A preview is a fixed snapshot; a new conference dataset may not
        // exist yet, so use the most recent available snapshot in that case.
        for (let attempt = 0; attempt < 6; attempt++) {
            const url = new URL(`datasets/all-footnotes-${season}-${year}.json`, gospelBuddySiteRoot);
            const response = await fetch(url);
            if (response.ok) return response.json();
            if (response.status !== 404) throw new Error(`Scripture dataset: HTTP ${response.status}`);
            if (season === 'oct') {
                season = 'apr';
            } else {
                season = 'oct';
                year--;
            }
        }
        throw new Error('No recent scripture dataset is available.');
    }

    function createTableView(entries, matthewVerses, markVerses, lukeVerses, johnVerses) {
        const uniqueEntries = {};
        entries.forEach(entry => {
            const talkId = entry.talk_id;
            if (!uniqueEntries[talkId]) {
                uniqueEntries[talkId] = {
                    ...entry,
                    counts: {
                        Matthew: new Set(),
                        Mark: new Set(),
                        Luke: new Set(),
                        John: new Set()
                    },
                    totals: {
                        Matthew: matthewVerses.length,
                        Mark: markVerses.length,
                        Luke: lukeVerses.length,
                        John: johnVerses.length
                    }
                };
            }
            if (matthewVerses.includes(entry.scripture) && entry.perc_quoted >= MIN_QUOTE_PERCENTAGE) {
                uniqueEntries[talkId].counts.Matthew.add(entry.scripture);
            }
            if (markVerses.includes(entry.scripture) && entry.perc_quoted >= MIN_QUOTE_PERCENTAGE) {
                uniqueEntries[talkId].counts.Mark.add(entry.scripture);
            }
            if (lukeVerses.includes(entry.scripture) && entry.perc_quoted >= MIN_QUOTE_PERCENTAGE) {
                uniqueEntries[talkId].counts.Luke.add(entry.scripture);
            }
            if (johnVerses.includes(entry.scripture) && entry.perc_quoted >= MIN_QUOTE_PERCENTAGE) {
                uniqueEntries[talkId].counts.John.add(entry.scripture);
            }
        });

        const uniqueEntriesArray = Object.values(uniqueEntries);
        uniqueEntriesArray.sort((a, b) => b.talk_id - a.talk_id);

        let tableHTML = `<br><br><div style="max-width: 100%; margin: auto; text-align: left;">
            <a href="https://www.mygospelbuddy.com/" style="font-size: 10pt; display: flex; align-items: center; gap: 5px; text-decoration: none; color: grey;">
                <img src="${new URL('assets/img/gospel-buddy-icon-nobg.png', gospelBuddySiteRoot).href}" alt="Gospel Buddy Logo" style="height: 1.8em;">
                Powered by the Gospel Buddy
            </a>
        </div>
        <table border="1" style="width: 100%; margin: auto; border-collapse: collapse; margin-top:12px;">
            <colgroup>
                <col style="width: auto;">
                <col style="width: auto;">
                <col style="width: auto;">
                <col style="width: auto;">
                <col style="width: auto;">
            </colgroup>
            <tr>
                <th style="text-align: center; font-size: 10pt;">%</th>
                <th style="text-align: center; font-size: 10pt;">Year</th>
                <th style="text-align: center; font-size: 10pt;">Month</th>
                <th style="text-align: center; font-size: 10pt;">Speaker</th>
                <th style="text-align: center; font-size: 10pt;">Title</th>
            </tr>`;

        uniqueEntriesArray.forEach(entry => {
            const maxVersion = Object.keys(entry.counts).reduce((a, b) => entry.counts[a].size > entry.counts[b].size ? a : b);
            const maxVersesQuoted = entry.counts[maxVersion].size;
            const totalVerses = entry.totals[maxVersion];
            const percentQuoted = totalVerses > 0 ? Math.round((maxVersesQuoted / totalVerses) * 100) : 0; // Check to prevent NaN
            const titleLink = entry.hyperlink ? `<a href="${entry.hyperlink}" target="_blank">${entry.title}</a>` : entry.title;
            tableHTML += `<tr>
                <td style="text-align: center; position: relative;">
                    <div style="background-color: #F39C12; width: ${percentQuoted}%; height: 100%; position: absolute; left: 0; top: 0;"></div>
                    <div style="position: relative; z-index: 1; font-size: 10pt;">${percentQuoted}%</div>
                </td>
                <td style="text-align: center; font-size: 10pt;">${entry.talk_year}</td>
                <td style="text-align: center; font-size: 10pt;">${entry.talk_month}</td>
                <td style="text-align: center; font-size: 10pt;">${entry.speaker}</td>
                <td style="text-align: center; font-size: 10pt;">${titleLink}</td>
            </tr>`;
        });

        tableHTML += '</table><small style="color:#bababa; font-size: 6pt; margin-left:15px; margin-top:3px;">% Column = percent of the most quoted version of the parable.</small><br><br>';
        return tableHTML;
    }

    async function displayTableForScripture(matthewVerses, markVerses, lukeVerses, johnVerses) {
        const scriptures = [...matthewVerses, ...markVerses, ...lukeVerses, ...johnVerses];
        const data = await fetchJSON();
        const filteredEntries = data.filter(entry => scriptures.includes(entry.scripture));
        const tableHTML = createTableView(filteredEntries, matthewVerses, markVerses, lukeVerses, johnVerses);
        document.getElementById("scripture-table-container").innerHTML = tableHTML;
    }

    const matthewVerses = window.matthewVerses || [];
    const markVerses = window.markVerses || [];
    const lukeVerses = window.lukeVerses || [];
    const johnVerses = window.johnVerses || [];
    const container = document.getElementById('scripture-table-container');
    if (!container) return;
    displayTableForScripture(matthewVerses, markVerses, lukeVerses, johnVerses).catch(() => {
        container.textContent = 'The scripture references could not load. Please try refreshing.';
    });
});
