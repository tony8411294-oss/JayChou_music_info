const CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQXj2wO5Du8FAOkwcO0Zf50ChGsETAa2TSx2i9oYfJUIfiLf2BqF6VitDqa1Y3Hc8wzkP0tR23m5YOH/pub?output=csv";
const REQUIRED_COLUMNS = ["歌曲", "次序", "專輯序", "專輯", "調性", "調式", "速度", "不適合接歌"];
const MAX_START_BPM_OFFSET = 10;
const MAX_ADJACENT_BPM_OFFSET = 5;
const MAX_START_KEY_DISTANCE = 5;
const MAX_ADJACENT_KEY_DISTANCE = 3;
const LONG_PRESS_DURATION = 550;
const LONG_PRESS_MOVE_THRESHOLD = 10;
const collator = new Intl.Collator("zh-Hant", { numeric: true, sensitivity: "base" });
const PITCH_CLASSES = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
  "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

const elements = {
  albumCount: document.querySelector("#album-count"),
  dataStatus: document.querySelector("#data-status"),
  errorPanel: document.querySelector("#error-panel"),
  mixError: document.querySelector("#mix-error"),
  mixForm: document.querySelector("#mix-form"),
  mixInput: document.querySelector("#mix-song-input"),
  mixList: document.querySelector("#mix-list"),
  mixResults: document.querySelector("#mix-results"),
  mixStop: document.querySelector("#mix-stop"),
  songOptions: document.querySelector("#song-options"),
  searchInput: document.querySelector("#search-input"),
  songList: document.querySelector("#song-list"),
  trackCount: document.querySelector("#track-count"),
};

let songs = [];
let sortState = { column: null, direction: 1 };
let songSuggestions = [];
let activeOptionIndex = -1;
let selectedSong = null;
let currentStartSong = null;
let skippedSongPositions = new Map();

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }

  return rows;
}

function parseSongs(csv) {
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new Error("CSV contains no song rows.");

  const headers = rows[0].map((header) => header.trim().replace(/^\uFEFF/, ""));
  const missingColumns = REQUIRED_COLUMNS.filter((column) => !headers.includes(column));
  if (missingColumns.length) {
    throw new Error(`CSV is missing required columns: ${missingColumns.join(", ")}`);
  }

  const columnIndex = Object.fromEntries(headers.map((header, index) => [header, index]));
  return rows.slice(1).map((cells) => {
    const value = (column) => (cells[columnIndex[column]] || "").trim();
    return {
      title: value("歌曲"),
      order: Number(value("次序")) || 0,
      albumOrder: Number(value("專輯序")) || 0,
      album: value("專輯"),
      key: value("調性"),
      mode: value("調式"),
      bpm: Number(value("速度")) || 0,
      unsuitable: value("不適合接歌").toUpperCase() === "V",
    };
  }).filter((song) => song.title);
}

function renderSongs(items) {
  const query = elements.searchInput.value.trim().toLocaleLowerCase();
  const sortedSongs = items.filter((song) => (
    !query || `${song.title} ${song.album} ${song.key} ${song.bpm}`.toLocaleLowerCase().includes(query)
  ));
  if (sortState.column) {
    const { column, direction } = sortState;
    sortedSongs.sort((first, second) => {
      const comparison = column === "sequence"
        ? first.albumOrder - second.albumOrder || first.order - second.order
        : typeof first[column] === "number" && typeof second[column] === "number"
          ? first[column] - second[column]
          : collator.compare(first[column], second[column]);
      return comparison * direction;
    });
  } else {
    sortedSongs.sort((first, second) => first.albumOrder - second.albumOrder || first.order - second.order);
  }

  const createCell = (className, text) => {
    const cell = document.createElement("td");
    if (className) cell.className = className;
    cell.textContent = text;
    return cell;
  };

  const fragment = document.createDocumentFragment();
  if (sortedSongs.length === 0) {
    const row = document.createElement("tr");
    const cell = createCell("table-message", query ? "沒有符合搜尋條件的歌曲。" : "沒有歌曲資料。");
    cell.colSpan = 5;
    row.append(cell);
    fragment.append(row);
  } else {
    sortedSongs.forEach((song, index) => {
      const row = document.createElement("tr");
      row.append(createCell("", String(index + 1)));
      row.append(createCell("song-title", song.title));
      row.append(createCell("album-name", song.album));

      const keyCell = document.createElement("td");
      const keyPill = document.createElement("span");
      keyPill.className = "key-pill";
      keyPill.textContent = song.key || "—";
      keyCell.append(keyPill);
      row.append(keyCell);
      row.append(createCell("bpm-value", song.bpm ? String(song.bpm) : "—"));
      fragment.append(row);
    });
  }

  elements.songList.replaceChildren(fragment);
}

function setLoading() {
  elements.errorPanel.hidden = true;
  elements.dataStatus.innerHTML = '<span class="status-spinner" aria-hidden="true"></span> 正在載入資料…';
  elements.songList.innerHTML = '<tr><td class="table-message" colspan="5">正在連線至公開試算表…</td></tr>';
}

async function loadSongs() {
  setLoading();
  try {
    const response = await fetch(CSV_URL, { cache: "no-store" });
    if (!response.ok) throw new Error(`CSV request failed (${response.status}).`);
    songs = parseSongs(await response.text());
    if (songs.length === 0) throw new Error("CSV contains no valid songs.");

    elements.trackCount.textContent = String(songs.length);
    elements.albumCount.textContent = String(new Set(songs.map((song) => song.album)).size);
    elements.dataStatus.textContent = "資料已同步";
    renderSongs(songs);
  } catch (error) {
    console.error("Unable to load the published song data.", error);
    elements.dataStatus.textContent = "載入失敗";
    elements.errorPanel.hidden = false;
    elements.songList.innerHTML = '<tr><td class="table-message" colspan="5">目前無法顯示歌曲資料。</td></tr>';
  }
}

function getPitchClass(key) {
  const tonic = key.replace(/m$/, "");
  return Object.prototype.hasOwnProperty.call(PITCH_CLASSES, tonic) ? PITCH_CLASSES[tonic] : null;
}

function getSemitoneDistance(firstKey, secondKey) {
  const firstPitch = getPitchClass(firstKey);
  const secondPitch = getPitchClass(secondKey);
  if (firstPitch === null || secondPitch === null) return null;
  const interval = Math.abs(firstPitch - secondPitch);
  return Math.min(interval, 12 - interval);
}

function closeSongOptions() {
  elements.songOptions.hidden = true;
  elements.mixInput.setAttribute("aria-expanded", "false");
  elements.mixInput.removeAttribute("aria-activedescendant");
  activeOptionIndex = -1;
}

function positionSongOptions() {
  if (elements.songOptions.hidden) return;
  const inputRect = elements.mixInput.getBoundingClientRect();
  const viewportHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const spaceBelow = viewportHeight - inputRect.bottom - 8;
  const spaceAbove = inputRect.top - 8;
  const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
  const availableSpace = openAbove ? spaceAbove : spaceBelow;
  elements.songOptions.classList.toggle("opens-above", openAbove);
  elements.songOptions.style.maxHeight = `${Math.max(80, Math.min(240, availableSpace))}px`;
}

function setActiveSongOption(index) {
  const options = [...elements.songOptions.querySelectorAll('[role="option"]:not([aria-disabled="true"])')];
  if (options.length === 0) return;
  activeOptionIndex = (index + options.length) % options.length;
  options.forEach((option, optionIndex) => {
    const active = optionIndex === activeOptionIndex;
    option.setAttribute("aria-selected", String(active));
    option.classList.toggle("is-active", active);
  });
  elements.mixInput.setAttribute("aria-activedescendant", options[activeOptionIndex].id);
  options[activeOptionIndex].scrollIntoView({ block: "nearest" });
}

function selectMixSong(song) {
  selectedSong = song;
  elements.mixInput.value = song.title;
  elements.mixError.hidden = true;
  closeSongOptions();
  elements.mixInput.focus();
  runMixForSong(song);
}

function renderSongOptions() {
  const query = elements.mixInput.value.trim().toLocaleLowerCase();
  songSuggestions = songs.filter((song) => (
    !query || `${song.title} ${song.album} ${song.key} ${song.bpm}`.toLocaleLowerCase().includes(query)
  ));
  activeOptionIndex = -1;
  const options = document.createDocumentFragment();

  if (songSuggestions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "song-options-empty";
    empty.setAttribute("role", "option");
    empty.setAttribute("aria-disabled", "true");
    empty.textContent = "找不到符合的歌曲。";
    options.append(empty);
  } else {
    songSuggestions.forEach((song, index) => {
      const option = document.createElement("button");
      option.id = `mix-song-option-${index}`;
      option.className = "song-option";
      option.type = "button";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.tabIndex = -1;

      const title = document.createElement("span");
      title.className = "song-option-title";
      title.textContent = song.title;
      const details = document.createElement("span");
      details.className = "song-option-details";
      details.textContent = `${song.album} · ${song.key} · ${song.bpm} BPM`;
      option.append(title, details);
      option.addEventListener("pointerdown", (event) => event.preventDefault());
      option.addEventListener("click", () => selectMixSong(song));
      options.append(option);
    });
  }

  elements.songOptions.replaceChildren(options);
  elements.songOptions.hidden = false;
  elements.mixInput.setAttribute("aria-expanded", "true");
  positionSongOptions();
}

function findNextSong(current, startSong, usedSongs, skippedSongs) {
  const candidates = songs.filter((song) => (
    !song.unsuitable
    && !usedSongs.has(song)
    && !skippedSongs.has(song)
    && song.mode === current.mode
    && song.bpm > 0
    && current.bpm > 0
    && Math.abs(song.bpm - startSong.bpm) <= MAX_START_BPM_OFFSET
    && Math.abs(song.bpm - current.bpm) <= MAX_ADJACENT_BPM_OFFSET
  ));

  const scored = candidates.map((song) => {
    const keyDistance = getSemitoneDistance(current.key, song.key);
    const startKeyDistance = getSemitoneDistance(startSong.key, song.key);
    if (keyDistance === null || startKeyDistance === null) {
      throw new Error(`無法計算「${song.title}」的調性距離（${song.key}）。`);
    }
    return {
      song,
      keyDistance,
      startKeyDistance,
      bpmDistance: Math.abs(song.bpm - current.bpm),
    };
  }).filter((candidate) => (
    candidate.startKeyDistance <= MAX_START_KEY_DISTANCE
    && candidate.keyDistance <= MAX_ADJACENT_KEY_DISTANCE
  ));

  scored.sort((first, second) => (
    first.bpmDistance - second.bpmDistance
    || first.keyDistance - second.keyDistance
    || first.song.albumOrder - second.song.albumOrder
    || first.song.order - second.song.order
  ));
  return scored.length > 0 ? scored[0].song : null;
}

function buildMixSequence(startSong, skippedSongs) {
  const sequence = [startSong];
  const usedSongs = new Set(sequence);
  let current = startSong;

  while (true) {
    const nextSong = findNextSong(current, startSong, usedSongs, skippedSongs);
    if (!nextSong) return sequence;
    sequence.push(nextSong);
    usedSongs.add(nextSong);
    current = nextSong;
  }
}

function refreshMixSequence() {
  if (!currentStartSong) return;
  try {
    const skippedSongs = new Set(skippedSongPositions.keys());
    renderMixSequence(buildMixSequence(currentStartSong, skippedSongs));
    elements.mixError.hidden = true;
  } catch (error) {
    console.error("Unable to rebuild the mix sequence.", error);
    elements.mixError.textContent = error.message;
    elements.mixError.hidden = false;
    elements.mixResults.hidden = true;
  }
}

function runMixForSong(startSong) {
  currentStartSong = startSong;
  skippedSongPositions = new Map();
  refreshMixSequence();
}

function toggleSkippedSong(song, displayPosition) {
  if (song === currentStartSong) return;
  if (skippedSongPositions.has(song)) {
    skippedSongPositions.delete(song);
  } else {
    skippedSongPositions.set(song, displayPosition);
  }
  refreshMixSequence();
}

function bindLongPressToggle(item, song, displayPosition) {
  if (song === currentStartSong) return;

  let pressTimer = null;
  let pressOrigin = null;
  const cancelPress = () => {
    if (pressTimer !== null) window.clearTimeout(pressTimer);
    pressTimer = null;
    pressOrigin = null;
  };

  item.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pressOrigin = { x: event.clientX, y: event.clientY };
    pressTimer = window.setTimeout(() => {
      pressTimer = null;
      pressOrigin = null;
      toggleSkippedSong(song, displayPosition);
    }, LONG_PRESS_DURATION);
  });
  item.addEventListener("pointermove", (event) => {
    if (
      pressOrigin
      && Math.hypot(event.clientX - pressOrigin.x, event.clientY - pressOrigin.y) > LONG_PRESS_MOVE_THRESHOLD
    ) cancelPress();
  });
  item.addEventListener("pointerup", cancelPress);
  item.addEventListener("pointercancel", cancelPress);
  item.addEventListener("pointerleave", cancelPress);
  item.addEventListener("contextmenu", (event) => event.preventDefault());
}

function renderMixSequence(sequence) {
  const items = document.createDocumentFragment();
  const skippedEntries = [...skippedSongPositions.entries()]
    .map(([song, position]) => ({ song, position }))
    .sort((first, second) => first.position - second.position);
  const displayEntries = [];
  let activeIndex = 0;
  let skippedIndex = 0;
  while (activeIndex < sequence.length || skippedIndex < skippedEntries.length) {
    const nextSkipped = skippedEntries[skippedIndex];
    if (nextSkipped && (nextSkipped.position <= displayEntries.length || activeIndex >= sequence.length)) {
      displayEntries.push({ song: nextSkipped.song, skipped: true, sequenceIndex: null });
      skippedIndex += 1;
    } else {
      displayEntries.push({ song: sequence[activeIndex], skipped: false, sequenceIndex: activeIndex });
      activeIndex += 1;
    }
  }

  displayEntries.forEach(({ song, skipped, sequenceIndex }, displayPosition) => {
    const item = document.createElement("li");
    item.className = "mix-item";
    item.dataset.displayPosition = String(displayPosition);
    if (sequenceIndex === 0) item.classList.add("mix-current");
    if (skipped) item.classList.add("is-skipped");
    bindLongPressToggle(item, song, displayPosition);

    const position = document.createElement("span");
    position.className = "mix-position";
    position.textContent = skipped ? "跳過" : String(sequenceIndex);

    const info = document.createElement("div");
    info.className = "mix-track-info";
    const title = document.createElement("strong");
    title.className = "mix-track-title";
    title.textContent = song.title;
    const album = document.createElement("span");
    album.className = "mix-track-album";
    album.textContent = song.album;
    info.append(title, album);

    const meta = document.createElement("div");
    meta.className = "mix-track-meta";
    const key = document.createElement("span");
    key.className = "mix-track-key";
    key.textContent = song.key;
    const bpm = document.createElement("span");
    bpm.className = "mix-track-bpm";
    bpm.textContent = `${song.bpm} BPM`;
    meta.append(key, bpm);

    item.append(position, info, meta);
    items.append(item);
  });

  elements.mixList.replaceChildren(items);
  elements.mixStop.textContent = "已無符合條件的下一首歌曲。";
  elements.mixResults.hidden = false;
}

elements.searchInput.addEventListener("input", () => renderSongs(songs));
elements.mixInput.addEventListener("focus", renderSongOptions);
elements.mixInput.addEventListener("input", () => {
  selectedSong = null;
  elements.mixError.hidden = true;
  renderSongOptions();
});
elements.mixInput.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (elements.songOptions.hidden) renderSongOptions();
    setActiveSongOption(activeOptionIndex + 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    if (elements.songOptions.hidden) renderSongOptions();
    setActiveSongOption(activeOptionIndex - 1);
  } else if (event.key === "Enter" && !elements.songOptions.hidden && activeOptionIndex >= 0) {
    event.preventDefault();
    selectMixSong(songSuggestions[activeOptionIndex]);
  } else if (event.key === "Escape") {
    closeSongOptions();
  }
});
elements.mixInput.addEventListener("blur", () => setTimeout(closeSongOptions, 100));
document.addEventListener("pointerdown", (event) => {
  if (!elements.mixForm.contains(event.target)) closeSongOptions();
});
window.addEventListener("resize", positionSongOptions);
window.addEventListener("scroll", positionSongOptions, true);

elements.mixForm.addEventListener("submit", (event) => {
  event.preventDefault();
  closeSongOptions();
  const title = elements.mixInput.value.trim();
  const startSong = selectedSong
    || songs.find((song) => song.title.toLocaleLowerCase() === title.toLocaleLowerCase());
  if (!startSong) {
    elements.mixError.textContent = "請從歌曲建議中選擇一首，或輸入完整歌曲名稱。";
    elements.mixError.hidden = false;
    elements.mixResults.hidden = true;
    return;
  }

  runMixForSong(startSong);
});
document.querySelector("#clear-mix").addEventListener("click", () => {
  elements.mixInput.value = "";
  selectedSong = null;
  currentStartSong = null;
  skippedSongPositions.clear();
  closeSongOptions();
  elements.mixResults.hidden = true;
  elements.mixError.hidden = true;
  elements.mixInput.focus();
});
document.querySelectorAll(".sort-button").forEach((button) => {
  button.addEventListener("click", () => {
    const column = button.dataset.sort;
    sortState = {
      column,
      direction: sortState.column === column ? -sortState.direction : 1,
    };
    document.querySelectorAll(".sort-button").forEach((item) => {
      const active = item.dataset.sort === column;
      item.closest("th").setAttribute("aria-sort", active ? (sortState.direction === 1 ? "ascending" : "descending") : "none");
      item.querySelector("span").textContent = active ? (sortState.direction === 1 ? "↑" : "↓") : "↕";
    });
    renderSongs(songs);
  });
});
document.querySelector("#retry-button").addEventListener("click", loadSongs);

const modeTabs = [...document.querySelectorAll('[role="tab"]')];
function activateTab(activeTab, moveFocus) {
  modeTabs.forEach((tab) => {
    const active = tab === activeTab;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  });
  if (moveFocus) activeTab.focus();
}

modeTabs.forEach((tab, index) => {
  tab.addEventListener("click", () => activateTab(tab, false));
  tab.addEventListener("keydown", (event) => {
    let nextIndex;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % modeTabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + modeTabs.length) % modeTabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = modeTabs.length - 1;
    else return;
    event.preventDefault();
    activateTab(modeTabs[nextIndex], true);
  });
});

loadSongs();
