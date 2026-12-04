(function () {
  "use strict";

  /*
   * 桌面端：preload 暴露的 window.fg 顶替了 VSCode 的 acquireVsCodeApi。
   * 消息协议和 webview 版完全一样（postMessage / onMessage），
   * 所以下面所有逻辑都不用改。
   */
  var vscode = {
    postMessage: function (msg) {
      window.fg.send(msg);
    }
  };

  var grid = document.getElementById("grid");
  var overlay = document.getElementById("overlay");
  var panel = document.getElementById("panel");
  var panelTitle = document.getElementById("panelTitle");
  var panelCount = document.getElementById("panelCount");
  var filesEl = document.getElementById("files");
  var toastEl = document.getElementById("toast");
  var rootPathEl = document.getElementById("rootPath");
  var backBtn = document.getElementById("back");
  var newBtn = document.getElementById("newBtn");
  var refreshBtn = document.getElementById("refreshBtn");
  var revealBtn = document.getElementById("revealBtn");
  var searchBtn = document.getElementById("searchBtn");
  var searchRow = document.getElementById("searchRow");
  var searchInput = document.getElementById("searchInput");
  var searchClear = document.getElementById("searchClear");

  var folders = [];
  var currentId = null;
  let relativeFolder = "", nestedFiles = null;
  const iconRequests = new Set();
  const wallpaperSelect=document.getElementById("wallpaperSelect");
  wallpaperSelect.innerHTML='<option value="">颜色背景</option>'+Object.entries(window.cellThemes).map(([key,[label]])=>'<option value="'+key+'">'+label+'</option>').join("");
  wallpaperSelect.onchange=()=>{if(currentId)vscode.postMessage({type:"setWallpaper",folderId:currentId,theme:wallpaperSelect.value});};
  function applyWallpaper(f){panel.style.setProperty("--panel-wallpaper",window.cellThemes[f.wallpaper]?.[1] || f.baseColor || "rgba(20,26,37,.72)");wallpaperSelect.value=f.wallpaper||"";}
  function newSubfolder(){if(!currentId)return;const id=currentId,relative=relativeFolder;askText("新建文件夹","新文件夹",name=>vscode.postMessage({type:"newSubfolder",folderId:id,relative,name}));}
  document.getElementById("newFolderButton").onclick=newSubfolder;
  document.getElementById("parentFolderButton").onclick=()=>{if(!relativeFolder)return;relativeFolder=relativeFolder.split("/").slice(0,-1).join("/");nestedFiles=null;vscode.postMessage({type:"listSubfolder",folderId:currentId,relative:relativeFolder});};
  const viewQuery = new URLSearchParams(location.search), standalone = viewQuery.has("view");
  let viewInitialized = false;
  if (standalone) document.body.classList.add("compare-window");
  var toastTimer = null;
  var previewClickTimer = null;
  var searchQuery = "";
  var desktopIconSize = 48;
  var suppressClickUntil=0;
  var layoutLocked=false;
  var fileLayout = [], newCellDraft = { icon: { type: "auto" }, dataUrl: null };
  var activeDrag=false,refreshAfterDrag=false;

  /* ---------------- 工具 ---------------- */

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove("show");
    }, 2600);
  }

  function findFolder(id) {
    for (var i = 0; i < folders.length; i++) {
      if (folders[i].id === id) return folders[i];
    }
    return null;
  }

  function tileEl(id) {
    return grid.querySelector('.tile[data-id="' + id + '"]');
  }

  /* 桌面端拖进来的是真实文件对象，用 preload 的 webUtils 换出绝对路径 */
  function readPaths(dt) {
    var out = [];
    if (!dt || !dt.files || !dt.files.length) return out;
    for (var i = 0; i < dt.files.length; i++) {
      var p = window.fg.pathForFile(dt.files[i]);
      if (p) out.push(p);
    }
    return out;
  }

  /* ---------------- 渲染网格 ---------------- */

  function render() {
    grid.innerHTML = "";

    if (!folders.length) {
      var hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.innerHTML =
        "还没有格子<br><span>点右上角 ＋ 建第一个，或者直接在这个目录下新建文件夹</span>";
      grid.appendChild(hint);
    }

    folders.forEach(function (f, index) {
      var wrap = document.createElement("div");
      wrap.className = "tile-wrap";
      var pos=f.position || {x:Math.max(8,innerWidth-500)+(index%5)*92,y:78+Math.floor(index/5)*96};
      place(wrap,pos);
      if(f.baseColor)wrap.style.setProperty("--cell-base",f.baseColor);

      var tile = document.createElement("button");
      tile.className = "tile";
      tile.type = "button";
      tile.dataset.id = f.id;
      tile.style.setProperty("--h", f.hue);
      tile.title = (f.note ? f.note + "\n" : "") + f.path + "（右键重命名或删除）";
      if (f.kind === "portal") tile.classList.add("portal-tile");
      tile.innerHTML = faceHTML(f) + '<div class="tile-name">' + escapeHtml(f.name) + "</div>";

      tile.addEventListener("click", function () {
        if(performance.now()<suppressClickUntil)return;
        openFolder(f.id);
      });

      tile.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        vscode.postMessage({ type: "cellMenu", folderId: f.id });
      });

      tile.addEventListener("dragover", function (e) {
        e.preventDefault();
        try {
          e.dataTransfer.dropEffect = f.kind === "portal" ? "none" : "move";
        } catch (err) {}
        tile.classList.add("drop-target");
      });

      tile.addEventListener("dragleave", function () {
        tile.classList.remove("drop-target");
      });

      tile.addEventListener("drop", function (e) {
        e.preventDefault();
        e.stopPropagation();
        tile.classList.remove("drop-target");
        var paths = readPaths(e.dataTransfer);
        if (paths.length) {
          vscode.postMessage({ type: "move", folderId: f.id, paths: paths });
        }
      });

      wrap.appendChild(tile);

      var edit = document.createElement("button");
      edit.className = "tile-edit";
      edit.type = "button";
      edit.title = "换个图标";
      edit.textContent = "🎨";
      edit.addEventListener("click", function (e) {
        e.stopPropagation();
        openIconPicker(f.id);
      });
      wrap.appendChild(edit);

      var search = document.createElement("button");
      search.className = "tile-search";
      search.type = "button";
      search.title = "在这个格子里搜索";
      search.textContent = "🔍";
      search.addEventListener("click", function (e) {
        e.stopPropagation();
        openFolder(f.id, true);
      });
      wrap.appendChild(search);

      grid.appendChild(wrap);
      movable(tile,wrap,function(p,event){
        const target = [...document.querySelectorAll('.bookcase')].find(el=>el.dataset.bookcaseId!==f.id&&inRect(event,el.getBoundingClientRect()));
        if(target && f.kind!=='bookcase')vscode.postMessage({type:'assignBookcase',folderId:f.id,bookcaseId:target.dataset.bookcaseId});
        else { f.position=p;vscode.postMessage({type:"saveLayout",kind:"cell",folderId:f.id,position:p}); }
      });
    });

    var add = document.createElement("button");
    add.className = "tile new";
    add.type = "button";
    add.innerHTML =
      '<div class="tile-face"><span class="icon">＋</span></div>' +
      '<div class="tile-name">新建格子</div>';
    add.addEventListener("click", function () {
      askNewCell();
    });
    place(add,{x:Math.max(8,innerWidth-115),y:78+Math.ceil(folders.length/5)*96});
    add.hidden=true;grid.appendChild(add);
  }

  /* 格子封面的三种形态 */
  function faceHTML(f) {
    var icon = f.icon || { type: "auto" };
    var body;

    if (icon.type === "image" && icon.url) {
      body = '<img class="tile-img" src="' + escapeHtml(icon.url) + '" alt="" draggable="false" />';
    } else if (icon.type === "pattern" && Object.hasOwn(window.cellPatterns, icon.value)) {
      body = '<img class="pattern-icon face-anim" src="./media/icons/' + icon.value + '.svg" alt="" draggable="false" />';
    } else if (icon.type === "emoji" && icon.value) {
      body = '<span class="icon face-anim">' + escapeHtml(icon.value) + "</span>";
    } else if (!f.files.length) {
      body = '<span class="icon face-anim">' + escapeHtml(f.fallbackIcon || "📁") + "</span>";
    } else {
      body = miniGridHTML(f.files, Math.max(22, Math.round(desktopIconSize * 0.78)));
    }

    return (
      '<div class="tile-face icon-' + (['round','plain'].indexOf(icon.appearance) >= 0 ? icon.appearance : 'card') + '">' +
      body +
      '<span class="badge">' + f.files.length + "</span>" +
      "</div>"
    );
  }

  /* 自动排列：取前 9 个文件的小图标，1/2/3 列自适应 */
  function miniGridHTML(files, width) {
    var picked = files.slice(0, 9);
    var n = picked.length;
    if (!n) return "";

    var cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
    var w = width || (cols === 1 ? 44 : cols === 2 ? 56 : 64);
    var font = Math.max(8, Math.round((w / cols) * 0.55));

    var cells = picked
      .map(function (file) {
        return (
          '<i class="mini" style="--h:' + file.hue + ";font-size:" + font + 'px">' +
          escapeHtml(file.icon) +
          "</i>"
        );
      })
      .join("");

    return (
      '<div class="mini-grid face-anim" style="width:' + w + "px;grid-template-columns:repeat(" + cols + ',1fr)">' +
      cells +
      "</div>"
    );
  }

  /* ---------------- 放大 / 收起 ---------------- */

  function openFolder(id, focusSearch) {
    var f = findFolder(id);
    if (!f) return;

    if (currentId && currentId !== id && !standalone) { vscode.postMessage({type:"openCompare",view:"cell",folderId:id}); return; }
    relativeFolder="";nestedFiles=null;
    currentId = id; panel.dataset.folderId = id;applyWallpaper(f);
    document.getElementById("cellColor").parentElement.hidden = f.kind === "bookcase";
    updatePanelNote(f);

    /* 每次打开都从干净的搜索状态开始 */
    searchQuery = "";
    if (searchInput) searchInput.value = "";
    if (searchRow) searchRow.hidden = true;

    panelTitle.textContent = f.name;
    document.getElementById("sortSelect").value = f.sort || "manual";
    document.getElementById("typeSelect").value = "all";
    renderFiles(f);
    panel.style.setProperty("--h", f.hue);
    panel.style.backgroundColor=f.baseColor || "rgba(20,26,37,.72)";applyWallpaper(f);
    document.getElementById("cellColor").value=f.baseColor||"#141a25";

    var tile = tileEl(id);
    var r = tile
      ? tile.getBoundingClientRect()
      : { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 120, height: 120 };

    /* 卡片尺寸：不铺满，留出四周的网格 */
    var w = Math.max(300, Math.min(880, window.innerWidth - 88));
    var h = Math.max(240, Math.min(620, window.innerHeight - 132));
    var left = f.panelPosition ? Math.max(0, Math.min(innerWidth-w, f.panelPosition.x)) : Math.round((window.innerWidth - w) / 2);
    var top = f.panelPosition ? Math.max(0, Math.min(innerHeight-h, f.panelPosition.y)) : Math.round((window.innerHeight - h) / 2);
    var radius = Math.min(56, Math.round(h * 0.11));

    panel.classList.remove("open");
    panel.style.transition = "none";
    panel.style.top = r.top + "px";
    panel.style.left = r.left + "px";
    panel.style.width = r.width + "px";
    panel.style.height = r.height + "px";
    panel.style.borderRadius = "50%";
    panel.style.opacity = "0";

    overlay.hidden = false;
    overlay.classList.remove("show");
    void overlay.offsetWidth;
    overlay.classList.add("show");
    document.body.classList.add("modal-open");

    void panel.offsetWidth;

    panel.style.transition =
      "top .46s cubic-bezier(.22,1,.36,1)," +
      "left .46s cubic-bezier(.22,1,.36,1)," +
      "width .46s cubic-bezier(.22,1,.36,1)," +
      "height .46s cubic-bezier(.22,1,.36,1)," +
      "border-radius .52s cubic-bezier(.6,0,.3,1)," +
      "opacity .18s ease";

    panel.style.top = top + "px";
    panel.style.left = left + "px";
    panel.style.width = w + "px";
    panel.style.height = h + "px";
    panel.style.borderRadius = radius + "px";
    panel.style.opacity = "1";

    panel.classList.add("open");
    document.dispatchEvent(new Event('cellOpened'));

    if (focusSearch) openSearch(true);
  }

  function closeFolder() {
    if (standalone) { vscode.postMessage({type:"closeCompare"}); return; }
    if (!currentId) return;

    if (previewPath) closePreview();

    var tile = tileEl(currentId);
    var r = tile
      ? tile.getBoundingClientRect()
      : { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 1, height: 1 };

    panel.classList.remove("open");
    panel.style.transition =
      "top .38s ease, left .38s ease, width .38s ease, height .38s ease," +
      "border-radius .42s cubic-bezier(.6,0,.3,1), opacity .22s ease .1s";
    panel.style.top = r.top + "px";
    panel.style.left = r.left + "px";
    panel.style.width = r.width + "px";
    panel.style.height = r.height + "px";
    panel.style.borderRadius = Math.round(r.width * 0.21) + "px";
    panel.style.opacity = "0";

    overlay.classList.remove("show");
    document.body.classList.remove("modal-open");

    currentId = null;
    window.setTimeout(function () {
      if (currentId) return; /* 期间又打开了别的格子 */
      overlay.hidden = true;
      panel.style.opacity = "";
    }, 420);
  }

  /* ---------------- 文件卡片 ---------------- */

  function renderFiles(f) {
    fileLayout = [];
    filesEl.innerHTML = "";
    document.getElementById("parentFolderButton").hidden=!relativeFolder;
    document.getElementById("newFolderButton").hidden=f.kind==="portal";
    const requestedFiles=nestedFiles || f.files;
    const missingIcons=requestedFiles.filter(file=>!file.systemIcon&&!iconRequests.has(file.path)).slice(0,200);
    if(missingIcons.length){missingIcons.forEach(file=>iconRequests.add(file.path));vscode.postMessage({type:"systemIcons",paths:missingIcons.map(file=>file.path)});}

    var list = window.fileView.select(nestedFiles || f.files, searchQuery, document.getElementById("typeSelect").value, document.getElementById("sortSelect").value);
    document.getElementById("trashZone").hidden = f.kind === "portal";
    document.getElementById("folderStatus").textContent = f.unavailable || (relativeFolder ? f.name + " / " + relativeFolder : f.kind === "portal" ? "映射 · 文件保留在原位置" : "");

    panelCount.textContent = (searchQuery || document.getElementById("typeSelect").value !== "all")
      ? list.length + " / " + requestedFiles.length + " 个匹配"
      : requestedFiles.length + " 个项目";
    filesEl.style.setProperty("--content-height", "200px");

    if (!list.length) {
      var empty = document.createElement("div");
      empty.className = "files-empty";
      empty.innerHTML = (searchQuery || document.getElementById("typeSelect").value !== "all")
        ? "没有匹配「" +
          escapeHtml(searchQuery) +
          "」的文件<br><span>换个关键词，或者点右上角清空搜索</span>"
        : f.unavailable ? escapeHtml(f.unavailable) : f.kind === "portal" ? "映射文件夹为空" : "这个格子还是空的<br><span>直接把文件拖到这张卡片内，就会移进这个文件夹</span>";
      filesEl.appendChild(empty);
      return;
    }

    list.forEach(function (file, idx) {
      var el = document.createElement("button");
      el.className = "file";
      el.dataset.path=file.path;
      const positionKey=(relativeFolder?relativeFolder+"/":"")+file.name;
      var saved=f.filePositions&&Object.prototype.hasOwnProperty.call(f.filePositions,positionKey)&&f.filePositions[positionKey];
      fileLayout.push({ element: el, index: idx, saved: !searchQuery && document.getElementById("sortSelect").value === "manual" && document.getElementById("typeSelect").value === "all" ? saved : null });
      el.type = "button";
      el.style.setProperty("--h", file.hue);
      el.title = file.path;

      var thumb = file.isDir ? '<div class="thumb"><img src="./media/icons/folder-native.svg" alt="" draggable="false" /></div>'
        : /\.(zip|rar|7z|gz|tar|xz)$/i.test(file.name) ? '<div class="thumb"><img src="./media/icons/zip-color.svg" alt="" draggable="false" /></div>' : file.thumb
        ? '<div class="thumb"><img src="' + escapeHtml(file.thumb) + '" alt="" draggable="false" /></div>'
        : file.systemIcon ? '<div class="thumb"><img src="' + escapeHtml(file.systemIcon) + '" alt="" draggable="false" /></div>' : '<div class="thumb"><span>' + escapeHtml(file.icon) + "</span></div>";

      el.innerHTML =
        thumb +
        '<div class="fbody">' +
        '<div class="fname">' +
        escapeHtml(file.name) +
        "</div>" +
        '<div class="fmeta">' +
        escapeHtml(file.sizeLabel) +
        " · " +
        escapeHtml(file.whenLabel) +
        "</div>" +
        "</div>" +
        '<span class="reveal" title="在资源管理器中显示">↗</span>';

      const childRelative=(relativeFolder?relativeFolder+"/":"")+file.name;
      function enterDirectory(){
        if(currentId!==f.id)return;
        if(previewPath)closePreview();
        relativeFolder=childRelative;nestedFiles=null;
        vscode.postMessage({type:"listSubfolder",folderId:currentId,relative:childRelative});
      }
      el.addEventListener("click", function (e) {
        if(performance.now()<suppressClickUntil)return;
        if (e.target && e.target.classList.contains("reveal")) return;
        /* 单击先等 220ms：如果紧接着来了双击，就取消预览直接打开 */
        clearTimeout(previewClickTimer);
        previewClickTimer = setTimeout(function () {
          previewClickTimer = null;
          if(file.isDir)enterDirectory();else openPreview(file, el);
        }, 220);
      });

      el.addEventListener("dblclick", function () {
        clearTimeout(previewClickTimer);
        previewClickTimer = null;
        if(file.isDir){enterDirectory();return;}
        if (previewPath) closePreview();
        vscode.postMessage({ type: "open", path: file.path });
      });

      var star = el.querySelector(".reveal");
      if (star) {
        star.addEventListener("click", function (e) {
          e.stopPropagation();
          vscode.postMessage({ type: "reveal", path: file.path });
        });
      }

      filesEl.appendChild(el);
      if(file.isDir && f.kind!=="portal"){
        el.addEventListener("dragover",event=>{event.preventDefault();el.classList.add("drop-target");});
        el.addEventListener("dragleave",()=>el.classList.remove("drop-target"));
        el.addEventListener("drop",event=>{event.preventDefault();event.stopPropagation();el.classList.remove("drop-target");const paths=readPaths(event.dataTransfer);if(paths.length)vscode.postMessage({type:"move",folderId:f.id,relative:(relativeFolder?relativeFolder+"/":"")+file.name,paths});});
      }
      if (f.kind !== "portal") movable(el,el,function(p,event){
        var trash=document.getElementById("trashZone").getBoundingClientRect(),box=panel.getBoundingClientRect();
        const folderTarget=list.find(item=>item.isDir&&item.path!==file.path&&[...filesEl.querySelectorAll('.file')].some(tile=>tile.dataset.path===item.path&&inRect(event,tile.getBoundingClientRect())));
        if(inRect(event,trash))vscode.postMessage({type:"trashFile",folderId:f.id,relative:relativeFolder,path:file.path});
        else if(!inRect(event,box)) { var dest=window.cellMicro.targetAt(event.clientX,event.clientY,f.id); if(dest)vscode.postMessage({type:"move",folderId:dest.dataset.id,paths:[file.path]}); else vscode.postMessage({type:"moveOut",folderId:f.id,relative:relativeFolder,path:file.path}); }
        else if(folderTarget)vscode.postMessage({type:"move",folderId:f.id,relative:(relativeFolder?relativeFolder+"/":"")+folderTarget.name,paths:[file.path]});
        else {document.getElementById("sortSelect").value="manual";f.sort="manual";f.filePositions=f.filePositions||{};f.filePositions[positionKey]=p;vscode.postMessage({type:"saveLayout",kind:"file",folderId:f.id,relative:relativeFolder,path:file.path,position:p});}
        renderFiles(f);
      },true);
    });
    layoutFiles();
  }

  function layoutFiles() {
    if (!currentId || activeDrag || filesEl.clientWidth <= 44) return;
    const cols = Math.max(1, Math.floor((filesEl.clientWidth - 44) / 90));
    let bottom = 180;
    fileLayout.forEach(item => {
      const p = item.saved && Number.isFinite(item.saved.x) && Number.isFinite(item.saved.y) ? item.saved : { x: 22 + item.index % cols * 90, y: 22 + Math.floor(item.index / cols) * 112 };
      item.element.style.left = Math.max(0, p.x) + "px"; item.element.style.top = Math.max(0, p.y) + "px";
      bottom = Math.max(bottom, p.y + item.element.offsetHeight + 24);
    });
    filesEl.style.setProperty("--content-height", bottom + "px");
  }
  new ResizeObserver(layoutFiles).observe(filesEl);

  function updatePanelNote(f) { const el = document.getElementById("panelNote"); el.textContent = f.note || ""; el.hidden = !f.note; }
  function refreshOpen() {
    if (!currentId) return;
    var f = findFolder(currentId);
    if (!f) {
      closeFolder();
      return;
    }
    applyWallpaper(f);
    if(relativeFolder){vscode.postMessage({type:"listSubfolder",folderId:currentId,relative:relativeFolder});return;}
    var keep = filesEl.scrollTop;
    panel.style.backgroundColor = f.baseColor || "rgba(20,26,37,.72)";
    panelTitle.textContent = f.name; updatePanelNote(f);
    renderFiles(f);
    filesEl.scrollTop = keep; /* 自动刷新时别把滚动位置弹回顶部 */
  }

  /* ---------------- 格内搜索 ---------------- */

  function openSearch(focus) {
    if (!searchRow) return;
    searchRow.hidden = false;
    if (focus) {
      searchInput.focus();
      vscode.postMessage({ type: "focusInput", id: "searchInput" });
    }
  }

  function closeSearch() {
    if (!searchRow) return;
    searchRow.hidden = true;
    searchQuery = "";
    searchInput.value = "";
    var f = findFolder(currentId);
    if (f) renderFiles(f);
  }

  /* ---------------- 文档预览 ---------------- */

  var previewEls = null;
  var previewPath = null;
  var previewSource = null, previewGeneration = 0, disposePDF = null, disposeSheet = null;
  function clearPDF() { previewGeneration++; if (disposePDF) { disposePDF(); disposePDF = null; } if(disposeSheet){disposeSheet();disposeSheet=null;} }

  function ensurePreview() {
    if (previewEls) return previewEls;

    var layer = document.createElement("div");
    layer.className = "preview-layer";
    layer.hidden = true;
    layer.innerHTML =
      '<div class="preview-card">' +
      '<div class="preview-head">' +
      '<span class="preview-icon" id="pvIcon">📄</span>' +
      '<span class="preview-title" id="pvTitle"></span>' +
      '<span class="preview-kind" id="pvKind"></span>' +
      '<button class="preview-close" id="pvDetach" type="button" title="独立窗口对比">↗</button>' +
      '<button class="preview-close" id="pvClose" type="button" title="关闭 (Esc)">✕</button>' +
      "</div>" +
      '<div class="preview-body" id="pvBody"></div>' +
      "</div>";
    document.body.appendChild(layer);

    layer.addEventListener("click", function (e) {
      if (e.target === layer) closePreview();
    });
    layer.querySelector("#pvClose").addEventListener("click", closePreview);
    layer.querySelector("#pvDetach").onclick = () => { vscode.postMessage({type:"openCompare",view:"preview",path:previewPath}); if(!standalone)closePreview(); };

    previewEls = {
      layer: layer,
      card: layer.querySelector(".preview-card"),
      icon: layer.querySelector("#pvIcon"),
      title: layer.querySelector("#pvTitle"),
      kind: layer.querySelector("#pvKind"),
      body: layer.querySelector("#pvBody")
    };
    return previewEls;
  }

  function extLabel(name) {
    var i = name.lastIndexOf(".");
    return i > 0 ? name.slice(i + 1).toUpperCase() : "FILE";
  }

  function fallbackRect() {
    return {
      top: Math.round(window.innerHeight / 2 - 40),
      left: Math.round(window.innerWidth / 2 - 40),
      width: 80,
      height: 80
    };
  }

  function openPreview(file, el) {
    if (previewPath && previewPath !== file.path) { vscode.postMessage({type:"openCompare",view:"preview",path:file.path}); return; }
    var p = ensurePreview();
    clearPDF();
    previewPath = file.path;
    previewSource = el;

    p.title.textContent = file.name;
    p.icon.textContent = file.icon || "📄";
    p.kind.textContent = extLabel(file.name);
    p.body.scrollTop = 0;
    p.body.innerHTML = '<div class="pv-loading">正在读取…</div>';

    var r = el && el.isConnected ? el.getBoundingClientRect() : null;
    if (!r || !r.width) r = fallbackRect();

    var w = Math.max(320, Math.min(900, window.innerWidth - 80));
    var h = Math.max(260, Math.min(680, window.innerHeight - 110));
    var left = Math.round((window.innerWidth - w) / 2);
    var top = Math.round((window.innerHeight - h) / 2);
    var radius = Math.min(52, Math.round(h * 0.1));

    var card = p.card;
    card.classList.remove("open");
    card.style.transition = "none";
    card.style.top = r.top + "px";
    card.style.left = r.left + "px";
    card.style.width = r.width + "px";
    card.style.height = r.height + "px";
    card.style.borderRadius = "50%";
    card.style.opacity = "0";

    p.layer.hidden = false;

    void card.offsetWidth;

    card.style.transition =
      "top .42s cubic-bezier(.22,1,.36,1)," +
      "left .42s cubic-bezier(.22,1,.36,1)," +
      "width .42s cubic-bezier(.22,1,.36,1)," +
      "height .42s cubic-bezier(.22,1,.36,1)," +
      "border-radius .48s cubic-bezier(.6,0,.3,1)," +
      "opacity .18s ease";

    card.style.top = top + "px";
    card.style.left = left + "px";
    card.style.width = w + "px";
    card.style.height = h + "px";
    card.style.borderRadius = radius + "px";
    card.style.opacity = "1";
    card.classList.add("open");

    vscode.postMessage({ type: "preview", path: file.path });
  }

  function closePreview() {
    if (standalone && viewQuery.get("view") === "preview") { vscode.postMessage({type:"closeCompare"}); return; }
    if (!previewEls || !previewPath) return;

    clearPDF();
    var card = previewEls.card;
    var el = previewSource;
    var r = el && el.isConnected ? el.getBoundingClientRect() : null;
    if (!r || !r.width) r = fallbackRect();

    card.classList.remove("open");
    card.style.transition =
      "top .3s ease, left .3s ease, width .3s ease, height .3s ease," +
      "border-radius .34s ease, opacity .2s ease .06s";
    card.style.top = r.top + "px";
    card.style.left = r.left + "px";
    card.style.width = r.width + "px";
    card.style.height = r.height + "px";
    card.style.borderRadius = "50%";
    card.style.opacity = "0";

    previewPath = null;
    previewSource = null;

    window.setTimeout(function () {
      if (previewPath) return;
      previewEls.layer.hidden = true;
    }, 320);
  }

  function metadataHTML(info) {
    if (!info) return "";
    const date = value => value ? new Date(value).toLocaleString() : "未知";
    const size = info.bytes === null ? "不统计文件夹总大小" : Number(info.bytes).toLocaleString() + " 字节";
    const rows = [["名称", info.name], ["类型", info.type], ["大小", size], ["创建时间", date(info.createdAt)], ["修改时间", date(info.modifiedAt)], ["访问时间", date(info.accessedAt)], ["位置", info.path]];
    return '<div class="pv-properties"><dl>' + rows.map(row => '<dt>' + escapeHtml(row[0]) + '</dt><dd>' + escapeHtml(row[1]) + '</dd>').join('') + '</dl></div>';
  }
  function renderPreview(data) {
    clearPDF(); const generation = previewGeneration, target = previewPath;
    var p = ensurePreview();
    if (data.label) p.kind.textContent = data.label;
    const properties = metadataHTML(data.metadata);
    if (data.kind === "markdown") p.body.innerHTML = '<div class="pv-doc">' + renderMarkdown(data.text || "") + '</div>';
    else if (data.kind === "html") p.body.innerHTML = '<div class="pv-doc">' + (data.html || "") + '</div>';
    else if(data.kind === "spreadsheet"){
      p.body.innerHTML='<div class="sheet-host"><div class="pv-loading">正在读取表格…</div></div>';
      const host=p.body.querySelector('.sheet-host');
      import('./spreadsheet-preview.mjs').then(viewer=>{
        if(generation!==previewGeneration||target!==previewPath)return;
        disposeSheet=viewer.showSpreadsheet(host,data.bytes);
      }).catch(()=>{if(generation===previewGeneration)host.textContent='表格组件加载失败，请用默认程序打开。';});
    }
    else if (data.kind === "pdf") {
      p.body.innerHTML = '<div class="pdf-host"><div class="pv-loading">正在载入 PDF…</div></div>';
      const host = p.body.querySelector('.pdf-host');
      import('./pdf-preview.mjs').then(viewer => {
        if (generation !== previewGeneration || target !== previewPath) return;
        disposePDF = viewer.showPDF(host, data.bytes);
        const pageInput = host.querySelector('#pdfPage');
        pageInput.addEventListener('focus', () => vscode.postMessage({ type: 'focusInput', id: 'pdfPage' }));
      }).catch(() => { if (generation === previewGeneration) host.textContent = 'PDF 组件加载失败，请用下方按钮打开。'; });
    } else {
      p.body.innerHTML = (data.image ? '<img class="pv-image" src="' + escapeHtml(data.image) + '" alt="图片预览" />' : '') + (data.hint ? '<p class="pv-hint">' + escapeHtml(data.hint) + '</p>' : '') + properties;
    }
    if (["markdown", "html", "pdf", "spreadsheet"].includes(data.kind)) p.body.insertAdjacentHTML('beforeend', '<details class="pv-meta-toggle"><summary>文件属性 · 创建时间与位置</summary>' + properties + '</details>');
    const actions = document.createElement('div'); actions.className = 'pv-file-actions';
    const open = document.createElement('button'); open.textContent = data.metadata?.isDirectory ? '打开文件夹' : '用默认程序打开'; open.onclick = () => vscode.postMessage({ type: 'open', path: target });
    const reveal = document.createElement('button'); reveal.textContent = '在资源管理器中显示'; reveal.onclick = () => vscode.postMessage({ type: 'reveal', path: target });
    actions.append(open, reveal); p.body.append(actions); p.body.scrollTop = 0;
  }

  /* 极简 Markdown：标题 / 列表 / 引用 / 代码块 / 行内样式，够看文档就行 */
  function renderMarkdown(src) {
    var lines = String(src).replace(/\r\n?/g, "\n").split("\n");
    var out = [];
    var list = null;
    var i = 0;

    function closeList() {
      if (list) {
        out.push("</" + list + ">");
        list = null;
      }
    }

    while (i < lines.length) {
      var line = lines[i];

      if (/^```/.test(line)) {
        closeList();
        var code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) {
          code.push(lines[i]);
          i++;
        }
        i++;
        out.push('<pre class="pv-code"><code>' + escapeHtml(code.join("\n")) + "</code></pre>");
        continue;
      }

      if (!line.trim()) {
        closeList();
        i++;
        continue;
      }

      var heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        closeList();
        var lv = heading[1].length;
        out.push("<h" + lv + ">" + inlineMd(heading[2]) + "</h" + lv + ">");
        i++;
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        closeList();
        out.push("<hr />");
        i++;
        continue;
      }

      if (/^>\s?/.test(line)) {
        closeList();
        var quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        out.push("<blockquote>" + inlineMd(quote.join(" ")) + "</blockquote>");
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        if (list !== "ul") {
          closeList();
          out.push("<ul>");
          list = "ul";
        }
        out.push("<li>" + inlineMd(line.replace(/^\s*[-*+]\s+/, "")) + "</li>");
        i++;
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        if (list !== "ol") {
          closeList();
          out.push("<ol>");
          list = "ol";
        }
        out.push("<li>" + inlineMd(line.replace(/^\s*\d+[.)]\s+/, "")) + "</li>");
        i++;
        continue;
      }

      closeList();
      var buf = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|>|```|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])
      ) {
        buf.push(lines[i]);
        i++;
      }
      out.push("<p>" + inlineMd(buf.join(" ")) + "</p>");
    }

    closeList();
    return out.join("\n");
  }

  function inlineMd(text) {
    var s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<span class="pv-img">🖼️ $1</span>');
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, label, href) {
      if (!/^(https?:|#|\/|\.)/i.test(href)) return label;
      return '<a href="' + href + '">' + label + "</a>";
    });
    return s;
  }

  /* ---------------- 图标选择 ---------------- */

  var EMOJI_SET = [
    "📁", "💼", "🖼️", "🎬", "🎵", "📝", "📚", "🧩",
    "🗂️", "🧾", "⭐", "❤️", "🔥", "⚡", "🎯", "🚀",
    "🌱", "☕", "🍀", "🏠", "💡", "🛠️", "📦", "🎨",
    "🐱", "🐶", "🦊", "🐼", "🐻", "🐨", "🐯", "🦁", "🐰", "🐸", "🐹", "🦉", "🐧", "🐤", "🦋", "🐢", "🐬", "🐳", "🦄", "🐲", "🌸", "🌻", "🌙", "☀️", "🍓", "🍉", "🎮", "🎧", "💎", "🏀", "⚽", "🎲"
  ];

  var pickerId = null;
  var pendingIconData = null;
  var iconModal = null;

  function buildModal() {
    var el = document.createElement("div");
    el.className = "modal-backdrop";
    el.hidden = true;
    el.style.zIndex = "4000";
    el.innerHTML =
      '<div class="modal">' +
      '<div class="modal-head">' +
      '<div class="modal-title" id="iconTitle">选择图标</div>' +
      '<button class="modal-close" id="iconClose" type="button" title="关闭">✕</button>' +
      "</div>" +
      '<div class="modal-body">' +
      '<label class="icon-appearance">图标外观 <select id="iconAppearance"><option value="card">方形底板</option><option value="round">圆形底板</option><option value="plain">独立图标（无底板）</option></select><button class="btn-ghost" id="applyAppearance">应用外观</button></label>' +
      '<div class="modal-label">跟随里面的文件</div>' +
      '<div id="autoRow"></div>' +
      '<div class="modal-label">内置图标</div>' +
      '<div class="emoji-grid" id="emojiGrid"></div>' +
      '<div class="modal-label">自定义图片</div>' +
      '<div class="upload-row">' +
      '<button class="pick-btn" id="pickBtn" type="button">选择图片…</button>' +
      '<span class="upload-hint">居中等比裁成正方形</span>' +
      "</div>" +
      '<div class="crop-preview" id="cropPreview" hidden>' +
      '<img id="cropImg" alt="" />' +
      '<div class="crop-actions">' +
      '<button class="btn-primary" id="applyIcon" type="button">应用</button>' +
      '<button class="btn-ghost" id="cancelIcon" type="button">取消</button>' +
      "</div>" +
      "</div>" +
      '<input type="file" id="iconFile" accept="image/*" style="display:none" />' +
      "</div>" +
      "</div>";
    document.body.appendChild(el);

    el.addEventListener("click", function (e) {
      if (e.target === el) closeIconPicker();
    });

    el.querySelector("#iconClose").addEventListener("click", closeIconPicker);

    el.querySelector("#pickBtn").addEventListener("click", function () {
      el.querySelector("#iconFile").click();
    });

    el.querySelector("#iconFile").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      cropSquare(
        file,
        256,
        function (dataUrl) {
          pendingIconData = dataUrl;
          el.querySelector("#cropImg").src = dataUrl;
          el.querySelector("#cropPreview").hidden = false;
        },
        function () {
          toast("这张图读不出来，换一张试试");
        }
      );
    });

    el.querySelector("#applyIcon").addEventListener("click", function () {
      if (!pendingIconData || !pickerId) return;
      chooseIcon({ type: "image", appearance: el.querySelector('#iconAppearance').value }, pendingIconData);
      closeIconPicker();
    });

    el.querySelector("#cancelIcon").addEventListener("click", function () {
      pendingIconData = null;
      el.querySelector("#cropPreview").hidden = true;
    });

    return el;
  }

  /* 居中正方形等比裁剪，缩放成 size×size 的 PNG */
  function cropSquare(file, size, ok, fail) {
    var reader = new FileReader();
    reader.onerror = fail;
    reader.onload = function () {
      var img = new Image();
      img.onerror = fail;
      img.onload = function () {
        var side = Math.min(img.width, img.height);
        var sx = Math.round((img.width - side) / 2);
        var sy = Math.round((img.height - side) / 2);
        var canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        ok(canvas.toDataURL("image/png"));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function openIconPicker(folderId) {
    var f = folderId === "__new__" ? { id: "__new__", name: "新格子", files: [], icon: newCellDraft.icon } : findFolder(folderId);
    if (!f) return;
    if (!iconModal) iconModal = buildModal();

    pickerId = folderId;
    pendingIconData = null;

    var icon = f.icon || { type: "auto" };
    var curType = icon.type || "auto";
    var appearance = iconModal.querySelector('#iconAppearance'), touched = false;
    appearance.value = icon.appearance || 'card'; appearance.onchange = () => { touched = true; };
    iconModal.querySelector('#applyAppearance').onclick = () => {
      if (pickerId === '__new__') { newCellDraft.icon.appearance = appearance.value; updateNewIcon(); }
      else vscode.postMessage({ type: 'setIconAppearance', folderId: pickerId, appearance: appearance.value });
      closeIconPicker();
    };

    iconModal.querySelector("#iconTitle").textContent = "图标 · " + f.name;

    var autoRow = iconModal.querySelector("#autoRow");
    autoRow.innerHTML = "";

    var previewHTML = f.files.length
      ? miniGridHTML(f.files, 40)
      : '<span style="font-size:22px">' + escapeHtml(f.fallbackIcon || "📁") + "</span>";

    var autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = "auto-opt" + (curType === "auto" ? " active" : "");
    autoBtn.innerHTML =
      '<span class="auto-preview">' +
      previewHTML +
      "</span>" +
      '<span class="auto-text">自动排列<em>当前 ' +
      f.files.length +
      " 个文件</em></span>";
    autoBtn.addEventListener("click", function () {
      chooseIcon({ type: "auto", appearance: appearance.value });
      closeIconPicker();
    });
    autoRow.appendChild(autoBtn);

    var emojiGrid = iconModal.querySelector("#emojiGrid");
    emojiGrid.innerHTML = "";
    Object.entries(window.cellPatterns).forEach(([value, label]) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'emoji-btn pattern-option';
      button.dataset.pattern = value; button.title = label; button.setAttribute('aria-label', label);
      if (curType === 'pattern' && icon.value === value) button.classList.add('active');
      const image = document.createElement('img'); image.src = './media/icons/' + value + '.svg'; image.alt = '';
      button.append(image); emojiGrid.append(button);
      button.onclick = () => { chooseIcon({ type: 'pattern', value, appearance: appearance.value }); closeIconPicker(); };
    });
    EMOJI_SET.forEach(function (emoji) {
      var b = document.createElement("button");
      b.type = "button";
      b.className =
        "emoji-btn" + (curType === "emoji" && icon.value === emoji ? " active" : "");
      b.textContent = emoji;
      b.addEventListener("click", function () {
        chooseIcon({ type: "emoji", value: emoji, appearance: touched ? appearance.value : "plain" });
        closeIconPicker();
      });
      emojiGrid.appendChild(b);
    });

    iconModal.querySelector("#cropPreview").hidden = true;
    iconModal.hidden = false;
  }

  function chooseIcon(icon, dataUrl) {
    if (pickerId === '__new__') { newCellDraft = { icon: icon, dataUrl: dataUrl || null }; updateNewIcon(); }
    else vscode.postMessage({ type: 'setIcon', folderId: pickerId, icon: icon, dataUrl: dataUrl });
  }
  function updateNewIcon() {
    const el = document.getElementById('newIconPreview'); if (!el) return;
    el.replaceChildren();
    if (newCellDraft.dataUrl) { const image = document.createElement('img'); image.src = newCellDraft.dataUrl; image.style.width = image.style.height = '30px'; el.append(image); }
    else if(newCellDraft.icon.type === 'pattern') { const image = document.createElement('img'); image.src = './media/icons/' + newCellDraft.icon.value + '.svg'; image.className = 'pattern-icon'; image.alt = ''; el.append(image); }
    else el.textContent = newCellDraft.icon.value || '📁';
  }
  function askNewCell() {
    newCellDraft = { icon: { type: 'auto', appearance: 'card' }, dataUrl: null };
    askText('新建格子', '新格子', function(name) { vscode.postMessage({ type: 'newCell', name: name, icon: newCellDraft.icon, dataUrl: newCellDraft.dataUrl, kind: document.getElementById('newCellType').value, bookcaseStyle: document.getElementById('newBookcaseStyle').value, note: document.getElementById("newCellNote").value, sessionPath: document.getElementById("newCellSession").value }); }, true);
    document.getElementById("newCellType").value = "local"; document.getElementById("newBookcaseStyle").value = "wood";
    document.getElementById("newCellNote").value = ""; document.getElementById("newCellSession").value = "";
    updateNewIcon();
  }
  function closeIconPicker() {
    if (!iconModal) return;
    iconModal.hidden = true;
    pickerId = null;
    pendingIconData = null;
  }

  /* ---------------- 文字输入弹窗（桌面端没有 showInputBox） ---------------- */

  var textModal = null;

  function askText(title, initial, onOk, creating) {
    if (!textModal) {
      var el = document.createElement("div");
      el.className = "modal-backdrop";
      el.hidden = true;
      el.innerHTML =
        '<div class="modal prompt-modal">' +
        '<div class="modal-head">' +
        '<div class="modal-title" id="askTitle"></div>' +
        '<button class="modal-close" id="askClose" type="button">✕</button>' +
        "</div>" +
        '<div class="modal-body">' +
        '<input class="prompt-input" id="askInput" type="text" />' +
        '<div id="newTypeRow" class="new-type" hidden><label>新建类型 <select id="newCellType"><option value="local">格子</option><option value="bookcase">书柜分区</option></select></label><label>书柜样式 <select id="newBookcaseStyle"><option value="wood">温润木质</option><option value="glass">雾面玻璃</option><option value="minimal">极简白色</option></select></label></div>' +
        '<div class="new-icon-row" id="newIconRow" hidden><button id="newIconButton" type="button"><span id="newIconPreview">📁</span>选择图标</button><small>可以在创建前选择动物、常用图标或照片</small></div>' +
        '<div class="new-notes" id="newCellNotes" hidden><label>备注 / 项目描述<textarea id="newCellNote" maxlength="2000" rows="3" placeholder="项目背景、下一步或本地会话摘记（可选）"></textarea></label><label>关联本地会话文件 / 目录<input id="newCellSession" placeholder="本地绝对路径（可选）" /></label></div>' +
        '<div class="prompt-actions">' +
        '<button class="btn-ghost" id="askCancel" type="button">取消</button>' +
        '<button class="btn-primary" id="askOk" type="button">确定</button>' +
        "</div>" +
        "</div>" +
        "</div>";
      document.body.appendChild(el);

      function hide() {
        el.hidden = true;
      }

      function submit() {
        var v = el.querySelector("#askInput").value.trim();
        if (!v) {
          el.querySelector("#askInput").focus();
          return;
        }
        hide();
        if (textModal.onOk) textModal.onOk(v);
      }

      el.addEventListener("click", function (e) {
        if (e.target === el) hide();
      });
      el.querySelector("#askClose").addEventListener("click", hide);
      el.querySelector("#askCancel").addEventListener("click", hide);
      el.querySelector("#askOk").addEventListener("click", submit);
      el.querySelector("#askInput").addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        } else if (e.key === "Escape") {
          e.stopPropagation();
          hide();
        }
      });

      el.querySelector("#newIconButton").onclick = () => openIconPicker("__new__");
      ["newCellNote", "newCellSession"].forEach(id => el.querySelector("#"+id).onfocus = () => vscode.postMessage({ type:"focusInput", id:id }));
      textModal = { el: el, onOk: null };
    }

    textModal.el.querySelector("#newTypeRow").hidden = !creating;
    textModal.el.querySelector("#newIconRow").hidden = !creating;
    textModal.el.querySelector("#newCellNotes").hidden = !creating;
    textModal.onOk = onOk;
    textModal.el.querySelector("#askTitle").textContent = title;
    var input = textModal.el.querySelector("#askInput");
    input.value = initial || "";
    textModal.el.hidden = false;
    input.focus();
    input.select();
    vscode.postMessage({ type: "focusInput", id: "askInput" });
  }

  /* ---------------- 事件 ---------------- */

  window.fg.onMessage(function (e) {
    var msg = e.data;
    if (!msg || !msg.type) return;

    if (msg.type === "state") {
      if(activeDrag){refreshAfterDrag=true;return;}
      folders = (msg.payload && msg.payload.folders) || [];
      var desktop = msg.payload && msg.payload.desktop;
      if (desktop) {
        layoutLocked = desktop.layoutLocked === true;
        document.body.classList.toggle("layout-locked", layoutLocked);
        if(desktop.toolbar)place(document.querySelector(".topbar"),desktop.toolbar);
        desktopIconSize = Math.max(32, Math.min(128, Number(desktop.iconSize) || 48));
        document.body.style.setProperty("--desktop-icon-size", desktopIconSize + "px");
      }
      if (rootPathEl) rootPathEl.textContent = (msg.payload && msg.payload.root) || "";
      render();
      refreshOpen();
      if (standalone && !viewInitialized) {
        viewInitialized = true;
        if (viewQuery.get('view') === 'cell') openFolder(viewQuery.get('id'));
        else { const file = folders.flatMap(f=>f.files).find(f=>f.path===viewQuery.get('path')); if(file)openPreview(file,null); }
      }
    } else if (msg.type === "inputFocused") {
      var focusEl = document.getElementById(msg.id);
      if (focusEl) focusEl.focus();
    } else if (msg.type === "subfolderState") {
      if(currentId===msg.folderId&&relativeFolder===msg.relative){nestedFiles=msg.files;renderFiles(findFolder(currentId));}
    } else if(msg.type === "requestRenameSubfolder"){
      const {folderId,relative,path,name}=msg;
      askText("重命名文件夹",name,newName=>vscode.postMessage({type:"renameSubfolder",folderId,relative,path,name:newName}));
    } else if (msg.type === "requestNewSubfolder") {
      if(currentId!==msg.folderId)openFolder(msg.folderId);
      newSubfolder();
    } else if (msg.type === "requestNewBookcase") {
      askNewCell();document.getElementById("newCellType").value="bookcase";
    } else if (msg.type === "requestCellIcon") {
      openIconPicker(msg.folderId);
    } else if (msg.type === "requestCellColor") {
      const cell = findFolder(msg.folderId);
      if (cell) askText("背景颜色（#RRGGBB）", cell.baseColor || "#27394b", function (color) {
        if (!/^#[0-9a-f]{6}$/i.test(color)) { toast("请输入六位十六进制颜色，例如 #27394b"); return; }
        vscode.postMessage({ type: "setColor", folderId: cell.id, color });
      });
    } else if (msg.type === "requestRenameCell") {
      var renameTarget = findFolder(msg.folderId);
      if (renameTarget) askText("重命名格子", renameTarget.name, function (name) { vscode.postMessage({ type: "renameCell", folderId: renameTarget.id, name: name }); });
    } else if (msg.type === "requestNewCell") {
      askNewCell();
    } else if (msg.type === "previewData") {
      if (msg.path === previewPath) renderPreview(msg.payload || {});
    } else if (msg.type === "toast") {
      toast(msg.message || "");
    }
  });

  // 预览中的链接交给系统浏览器，应用窗口始终停留在格子页面。
  document.addEventListener("click", function (event) {
    var link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    var href = link.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) vscode.postMessage({ type: "openExternal", url: href });
    else toast("此链接暂不支持，请在原文档中打开");
  });
  document.addEventListener("dragover", function (event) { event.preventDefault(); });
  document.addEventListener("drop", function (event) { event.preventDefault(); });

  panel.addEventListener("contextmenu", event => {
    if (!currentId || event.target.closest("input,textarea,select") || event.target.closest("button:not(.file)")) return;
    event.preventDefault();
    const file = event.target.closest(".file");
    vscode.postMessage({ type: event.target.closest(".panel-head") ? "cellMenu" : "fileMenu", folderId: currentId, relative: relativeFolder, path: file?.dataset.path });
  });
  document.addEventListener("contextmenu",event=>{if(standalone||event.target.closest(".tile,.bookcase,.panel,.preview-card,.modal,input,textarea,select,button,a"))return;event.preventDefault();vscode.postMessage({type:"workspaceMenu"});});
  backBtn.addEventListener("click", closeFolder);
  document.getElementById("cellDetachBtn").onclick = () => { vscode.postMessage({type:"openCompare",view:"cell",folderId:currentId}); if(!standalone)closeFolder(); };
  document.getElementById("sortSelect").addEventListener("change", function (e) {
    var f = findFolder(currentId);
    if (f) { renderFiles(f); vscode.postMessage({ type: "setSort", folderId: f.id, sort: e.target.value }); }
  });
  document.getElementById("typeSelect").addEventListener("change", function () { var f = findFolder(currentId); if (f) renderFiles(f); });

  if (rootPathEl) {
    rootPathEl.addEventListener("click", function () {
      vscode.postMessage({ type: "pickRoot" });
    });
  }

  if (newBtn) {
    newBtn.addEventListener("click", function () {
      askNewCell();
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener("click", function () {
      vscode.postMessage({ type: "refresh" });
    });
  }

  if (revealBtn) {
    revealBtn.addEventListener("click", function () {
      var f = findFolder(currentId);
      if (f) vscode.postMessage({ type: "reveal", path: f.path });
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener("click", function () {
      if (searchRow.hidden) openSearch(true);
      else closeSearch();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", function () {
      searchQuery = searchInput.value.trim();
      var f = findFolder(currentId);
      if (f) renderFiles(f);
    });

    /* 在搜索框里按 Esc 只收起搜索，不要顺手把整张卡关了 */
    searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeSearch();
      }
    });
  }

  if (searchClear) {
    searchClear.addEventListener("click", function () {
      searchInput.value = "";
      searchQuery = "";
      var f = findFolder(currentId);
      if (f) renderFiles(f);
      searchInput.focus();
    });
  }

  document.addEventListener("keydown", function (e) {
    if (currentId && !e.shiftKey && document.getElementById("workspaceLayer").hidden && (e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
      e.preventDefault();
      openSearch(true);
    }
  });

  overlay.addEventListener("click", function (e) {
    if (e.target === overlay) closeFolder();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (!document.getElementById("workspaceLayer").hidden) return;
    if (textModal && !textModal.el.hidden) return;
    if (iconModal && !iconModal.hidden) {
      closeIconPicker();
      return;
    }
    if (previewPath) {
      closePreview();
      return;
    }
    if (searchRow && !searchRow.hidden) {
      closeSearch();
      return;
    }
    if (currentId) closeFolder();
    else vscode.postMessage({ type: "endPeek" });
  });

  window.addEventListener("resize", function () {
    if (currentId && !standalone) closeFolder();
    else if (currentId) layoutFiles();
  });

  function place(el,p){el.style.left=Math.max(0,Math.min(innerWidth-80,p.x))+"px";el.style.top=Math.max(0,Math.min(innerHeight-60,p.y))+"px";el.style.right="auto";}
  function inRect(e,r){return e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;}
  function movable(handle,el,done,fileMode,panelMode){
    handle.addEventListener("pointerdown",function(e){
      if(handle.closest(".bookcase-members"))return;
      if (standalone && panelMode) return;
      if (layoutLocked && !fileMode && !panelMode) return;
      if (panelMode && e.target.closest("button,input,select")) return;
      if(e.button!==0 || e.target.closest(".reveal") || (!fileMode && e.target.closest(".tile-edit,.tile-search")))return;
      var start={x:e.clientX,y:e.clientY},origin={x:parseFloat(el.style.left)||el.offsetLeft,y:parseFloat(el.style.top)||el.offsetTop},moved=false,ghost=null;
      el.style.right="auto";
      handle.setPointerCapture(e.pointerId);
      activeDrag=true;
      vscode.postMessage({type:"dragState",active:true});
      scheduleRegions();
      function move(ev){
        var dx=ev.clientX-start.x,dy=ev.clientY-start.y;
        if(!moved&&Math.hypot(dx,dy)<6)return;
        if(panelMode)el.style.transition="none";
        moved=true;suppressClickUntil=performance.now()+600;clearTimeout(previewClickTimer);
        el.classList.add("dragging");
        el.style.left=Math.max(0,origin.x+dx)+"px";el.style.top=Math.max(0,origin.y+dy)+"px";
        if(fileMode){
          el.style.left=origin.x+"px";el.style.top=origin.y+"px";
          if(!ghost){ghost=el.cloneNode(true);ghost.className="file file-drag-ghost";document.body.appendChild(ghost);}
          var gx=ev.clientX,gy=ev.clientY,box=panel.getBoundingClientRect();
          if(window.cellMicro.motion() && !inRect(ev,box)) {
            var edgeX=Math.max(box.left,Math.min(box.right,gx)),edgeY=Math.max(box.top,Math.min(box.bottom,gy)),distance=Math.hypot(gx-edgeX,gy-edgeY),pull=distance<72 ? .3 : 0;
            gx+=(edgeX-gx)*pull;gy+=(edgeY-gy)*pull;
          }
          ghost.style.left=(gx-28)+"px";ghost.style.top=(gy-28)+"px";
          if(!inRect(ev,box))window.cellMicro.drag(gx,gy,ghost,currentId);else window.cellMicro.clear();
          document.getElementById("trashZone").classList.toggle("drag-over",inRect(ev,document.getElementById("trashZone").getBoundingClientRect()));
        }
      }
      function up(ev){
        document.removeEventListener("pointermove",move,true);document.removeEventListener("pointerup",up,true);document.removeEventListener("pointercancel",cancel,true);
        if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId);
        el.classList.remove("dragging");
        if(ghost)ghost.remove();document.getElementById("trashZone").classList.remove("drag-over");
        window.cellMicro.clear();
        activeDrag=false;
        vscode.postMessage({type:"dragState",active:false});
        scheduleRegions();
        if(moved){
          if(!fileMode){el.style.left=Math.max(0,Math.min(innerWidth-el.offsetWidth,parseFloat(el.style.left)))+"px";el.style.top=Math.max(0,Math.min(innerHeight-el.offsetHeight,parseFloat(el.style.top)))+"px";}
          suppressClickUntil=performance.now()+400;done(fileMode ? {x:Math.max(0,origin.x+ev.clientX-start.x),y:Math.max(0,origin.y+ev.clientY-start.y)} : {x:parseFloat(el.style.left),y:parseFloat(el.style.top)},ev);scheduleRegions();
        }
        if(refreshAfterDrag){refreshAfterDrag=false;vscode.postMessage({type:"refresh"});}
      }
      function cancel(ev){moved=false;el.style.left=origin.x+"px";el.style.top=origin.y+"px";up(ev);}
      document.addEventListener("pointermove",move,true);document.addEventListener("pointerup",up,true);document.addEventListener("pointercancel",cancel,true);
    });
  }
  movable(panel.querySelector('.panel-head'), panel, function(p) {
    const f = findFolder(currentId); if (!f) return;
    f.panelPosition = p; vscode.postMessage({ type: 'saveLayout', kind: 'panel', folderId: currentId, position: p });
  }, false, true);
  var toolbar=document.querySelector(".topbar");
  movable(toolbar.querySelector(".brand"),toolbar,function(p){vscode.postMessage({type:"saveLayout",kind:"toolbar",position:p});});
  panel.addEventListener("dragover",function(e){e.preventDefault();var f=findFolder(currentId);e.dataTransfer.dropEffect=f&&f.kind!=="portal"?"move":"none";if(f&&f.kind!=="portal")panel.classList.add("drop-target");});
  panel.addEventListener("dragleave",function(e){if(!panel.contains(e.relatedTarget))panel.classList.remove("drop-target");});
  panel.addEventListener("drop",function(e){e.preventDefault();e.stopPropagation();panel.classList.remove("drop-target");var paths=readPaths(e.dataTransfer);if(currentId&&paths.length)vscode.postMessage({type:"move",folderId:currentId,relative:relativeFolder,paths:paths});});
  document.addEventListener("sectionDrag",event=>{
    activeDrag=event.detail;
    scheduleRegions();
    if(!activeDrag && refreshAfterDrag){refreshAfterDrag=false;vscode.postMessage({type:"refresh"});}
  });
  document.getElementById("cellColor").addEventListener("change",function(e){if(currentId){panel.style.backgroundColor=e.target.value;vscode.postMessage({type:"setColor",folderId:currentId,color:e.target.value});}});

  document.getElementById("rootBtn").addEventListener("click", function () { vscode.postMessage({ type: "pickRoot" }); });
  document.getElementById("menuBtn").addEventListener("click", function () { vscode.postMessage({ type: "desktopMenu" }); });

  // 使用真实窗口区域裁剪，鼠标经过时不再切换透明/透传窗口样式。
  var regionsPending = false, lastRegions = "", regionUntil = 0,dragRegionsActive=false;
  function scheduleRegions() {
    regionUntil = performance.now() + 550;
    if (regionsPending) return;
    regionsPending = true;
    requestAnimationFrame(reportRegions);
  }
  function reportRegions() {
    if(activeDrag){lastRegions="";if(!dragRegionsActive){dragRegionsActive=true;vscode.postMessage({type:"desktopRegions",rects:[{x:0,y:0,width:innerWidth,height:innerHeight}]});}regionsPending=false;return;}
    dragRegionsActive=false;
    var rects = [];
    document.querySelectorAll(".topbar, .tile-wrap, .tile.new, .empty-hint, .panel, .preview-card, .modal, .workspace-card, .update-notice, .toast.show").forEach(function (el) {
      if (el.closest("[hidden]")) return;
      var box = el.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) return;
      if (el.classList.contains("panel") && !el.classList.contains("open")) return;
      var pad = 12;
      rects.push({ x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: Math.min(innerWidth, box.right + pad) - Math.max(0, box.x - pad), height: Math.min(innerHeight, box.bottom + pad) - Math.max(0, box.y - pad) });
    });
    var key = JSON.stringify(rects);
    if (key !== lastRegions) { lastRegions = key; vscode.postMessage({ type: "desktopRegions", rects: rects }); }
    if (performance.now() < regionUntil) requestAnimationFrame(reportRegions);
    else regionsPending = false;
  }
  new MutationObserver(scheduleRegions).observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ["hidden", "class", "style"] });
  document.addEventListener("scroll", scheduleRegions, true);
  window.addEventListener("resize", scheduleRegions);
  document.addEventListener("focusin", function (event) {
    if (["askInput", "searchInput", "globalSearchInput", "rulesInput"].includes(event.target.id)) vscode.postMessage({ type: "focusInput", id: event.target.id });
  });
  scheduleRegions();

  render();
})();
