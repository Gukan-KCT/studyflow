import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

export function decodeXmlEntities(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Checks whether a text string is a template placeholder, random noise,
 * or non-semantic gibberish (e.g., "JHKCNSDFMVDGHJHBJHGB").
 */
export function isPlaceholderGibberish(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  if (t.length < 3) return false;

  // Known PowerPoint dummy template text
  if (/^(?:click to add|lorem ipsum|sample text|title here|body text|subtitle here)/i.test(t)) {
    return true;
  }

  // Pure consonant sequences >= 8 characters (e.g. JHKCNSDFMVDGHJHBJHGB)
  if (t.length >= 8 && !/[aeiouAEIOU]/.test(t)) {
    return true;
  }

  // 10+ consecutive consonants inside text
  if (/[bcdfghjklmnpqrstvwxyzBCDFGHJKLMNPQRSTVWXYZ]{10,}/.test(t)) {
    return true;
  }

  return false;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: false,
  preserveOrder: false,
});

function toArray(val) {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

/**
 * Checks whether whitespace should be inserted between adjacent text runs.
 * Preserves compound words (e.g., "in" + "ter" + "national" -> "international", "semi-" + "supervised" -> "semi-supervised")
 * while separating distinct sentences or title-body boundaries (e.g. "Overview" + "The" -> "Overview The").
 */
function shouldInsertSpaceBetweenRuns(prevText, nextText) {
  if (!prevText || !nextText) return false;
  if (/\s$/.test(prevText) || /^\s/.test(nextText)) return false;

  const lastChar = prevText.slice(-1);
  const firstChar = nextText.charAt(0);

  // If previous run ends with punctuation (.:,;!?) and next starts with letter/digit
  if (/[.:,;!?]/.test(lastChar) && /[a-zA-Z0-9]/.test(firstChar)) {
    return true;
  }

  // If previous run ends with a lowercase letter and next starts with an uppercase letter (e.g. "Overview" + "The", "Battles" + "Stalingrad")
  if (/[a-z]/.test(lastChar) && /[A-Z]/.test(firstChar)) {
    return true;
  }

  // If previous run ends with a digit and next starts with a letter, or vice versa (e.g. "1943" + "D-Day")
  if ((/\d/.test(lastChar) && /[a-zA-Z]/.test(firstChar)) || (/[a-zA-Z]/.test(lastChar) && /\d/.test(firstChar))) {
    return true;
  }

  return false;
}

/**
 * Extract text from a `<p:txBody>` OpenXML element preserving runs and line breaks.
 */
function extractParagraphsFromTxBody(txBody) {
  if (!txBody) return [];
  const pList = toArray(txBody['a:p']);
  const paragraphs = [];

  for (const p of pList) {
    if (!p) continue;
    let pText = '';

    // Handle direct runs <a:r>
    const rList = toArray(p['a:r']);
    // Handle line breaks <a:br>
    const brList = toArray(p['a:br']);
    // Handle fields <a:fld>
    const fldList = toArray(p['a:fld']);

    // Check if runs exist
    if (rList.length > 0) {
      for (const r of rList) {
        if (!r) continue;
        const tVal = r['a:t'];
        const textStr = typeof tVal === 'object' ? tVal?.['#text'] ?? '' : tVal ?? '';
        const decoded = decodeXmlEntities(String(textStr));
        if (shouldInsertSpaceBetweenRuns(pText, decoded)) {
          pText += ' ';
        }
        pText += decoded;
      }
    } else if (fldList.length > 0) {
      for (const f of fldList) {
        if (!f) continue;
        const tVal = f['a:t'];
        const textStr = typeof tVal === 'object' ? tVal?.['#text'] ?? '' : tVal ?? '';
        const decoded = decodeXmlEntities(String(textStr));
        if (shouldInsertSpaceBetweenRuns(pText, decoded)) {
          pText += ' ';
        }
        pText += decoded;
      }
    }

    const trimmed = pText.trim();
    if (trimmed.length > 0) {
      // Check if bullet style is present
      const pPr = p['a:pPr'];
      const hasBullet = pPr && (pPr['a:buChar'] || pPr['a:buAutoNum'] || pPr['@_marL']);
      paragraphs.push({
        text: trimmed,
        isBullet: Boolean(hasBullet),
      });
    }
  }

  return paragraphs;
}

/**
 * Recursively extracts shapes, tables, and pictures from an OpenXML shape tree.
 */
function traverseShapeTree(container, collected) {
  if (!container || typeof container !== 'object') return;

  // 1. Standard shapes: <p:sp>
  for (const sp of toArray(container['p:sp'])) {
    if (!sp) continue;
    const nvSpPr = sp['p:nvSpPr'] || {};
    const cNvPr = nvSpPr['p:cNvPr'] || {};
    const nvPr = nvSpPr['p:nvPr'] || {};
    const ph = nvPr['p:ph'] || {};
    const phType = ph['@_type'] || null;

    const xfrm = sp['p:spPr']?.['a:xfrm'] || {};
    const off = xfrm['a:off'] || {};
    const ext = xfrm['a:ext'] || {};

    const x = off['@_x'] != null ? Number(off['@_x']) : null;
    const y = off['@_y'] != null ? Number(off['@_y']) : null;
    const cx = ext['@_cx'] != null ? Number(ext['@_cx']) : null;
    const cy = ext['@_cy'] != null ? Number(ext['@_cy']) : null;

    const paragraphs = extractParagraphsFromTxBody(sp['p:txBody']);
    collected.shapes.push({
      name: cNvPr['@_name'] || null,
      phType,
      x,
      y,
      cx,
      cy,
      paragraphs,
    });
  }

  // 2. Connectors: <p:cxnSp>
  for (const cxn of toArray(container['p:cxnSp'])) {
    if (!cxn) continue;
    const paragraphs = extractParagraphsFromTxBody(cxn['p:txBody']);
    if (paragraphs.length > 0) {
      collected.shapes.push({
        name: cxn['p:nvCxnSpPr']?.['p:cNvPr']?.['@_name'] || null,
        phType: null,
        x: null,
        y: null,
        cx: null,
        cy: null,
        paragraphs,
      });
    }
  }

  // 3. Graphic frames: <p:graphicFrame> (Tables, Diagrams, Charts)
  for (const gf of toArray(container['p:graphicFrame'])) {
    if (!gf) continue;
    const graphicData = gf['a:graphic']?.['a:graphicData'] || {};
    const tbl = graphicData['a:tbl'];

    if (tbl) {
      // Table found!
      const trList = toArray(tbl['a:tr']);
      const rows = [];
      for (const tr of trList) {
        if (!tr) continue;
        const tcList = toArray(tr['a:tc']);
        const rowCells = [];
        for (const tc of tcList) {
          if (!tc) continue;
          const cellParas = extractParagraphsFromTxBody(tc['a:txBody']);
          const cellText = cellParas.map((p) => p.text).join(' ');
          rowCells.push(cellText);
        }
        if (rowCells.some((c) => c.length > 0)) {
          rows.push(rowCells);
        }
      }
      if (rows.length > 0) {
        collected.tables.push(rows);
      }
    }
  }

  // 4. Pictures: <p:pic>
  for (const pic of toArray(container['p:pic'])) {
    if (!pic) continue;
    const cNvPr = pic['p:nvPicPr']?.['p:cNvPr'] || {};
    const blip = pic['p:blipFill']?.['a:blip'] || {};
    const embedId = blip['@_r:embed'] || blip['@_r:link'] || null;

    const xfrm = pic['p:spPr']?.['a:xfrm'] || {};
    const off = xfrm['a:off'] || {};
    const ext = xfrm['a:ext'] || {};

    const x = off['@_x'] != null ? Number(off['@_x']) : null;
    const y = off['@_y'] != null ? Number(off['@_y']) : null;
    const cx = ext['@_cx'] != null ? Number(ext['@_cx']) : null;
    const cy = ext['@_cy'] != null ? Number(ext['@_cy']) : null;

    if (embedId) {
      collected.pictureShapes.push({
        embedId,
        name: cNvPr['@_name'] || null,
        desc: cNvPr['@_descr'] || null,
        x,
        y,
        cx,
        cy,
      });
    }
  }

  // 5. Grouped shapes: <p:grpSp> (recurse!)
  for (const grp of toArray(container['p:grpSp'])) {
    if (!grp) continue;
    traverseShapeTree(grp, collected);
  }
}

/**
 * Parses SmartArt diagram data from `ppt/diagrams/dataN.xml`.
 */
function parseSmartArtDiagram(xmlContent) {
  if (!xmlContent) return null;
  try {
    const parsed = xmlParser.parse(xmlContent);
    const dataModel = parsed?.['dgm:dataModel'];
    if (!dataModel) return null;

    const ptList = toArray(dataModel?.['dgm:ptLst']?.['dgm:pt']);
    const cxnList = toArray(dataModel?.['dgm:cxnLst']?.['dgm:cxn']);

    const pointMap = new Map();
    const orderedPoints = [];

    for (const pt of ptList) {
      if (!pt) continue;
      const modelId = pt['@_modelId'];
      const t = pt['dgm:t'];
      let text = '';
      if (t) {
        const pList = toArray(t['a:p']);
        for (const p of pList) {
          const rList = toArray(p?.['a:r']);
          for (const r of rList) {
            const tVal = r?.['a:t'];
            const str = typeof tVal === 'object' ? tVal?.['#text'] ?? '' : tVal ?? '';
            text += decodeXmlEntities(String(str));
          }
        }
      }
      const trimmed = text.trim();
      if (trimmed && !isPlaceholderGibberish(trimmed)) {
        pointMap.set(modelId, trimmed);
        orderedPoints.push({ modelId, text: trimmed });
      }
    }

    if (orderedPoints.length === 0) return null;

    // Resolve parent-child connections
    const childrenMap = new Map();
    const hasParent = new Set();

    for (const cxn of cxnList) {
      const srcId = cxn['@_srcId'];
      const destId = cxn['@_destId'];
      if (pointMap.has(srcId) && pointMap.has(destId)) {
        if (!childrenMap.has(srcId)) childrenMap.set(srcId, []);
        childrenMap.get(srcId).push(destId);
        hasParent.add(destId);
      }
    }

    // Build hierarchical items
    const hierarchy = [];
    const roots = orderedPoints.filter((pt) => !hasParent.has(pt.modelId));

    function buildNode(nodeId, depth = 0) {
      const text = pointMap.get(nodeId);
      if (!text) return;
      hierarchy.push({ depth, text });
      const children = childrenMap.get(nodeId) || [];
      for (const chId of children) {
        buildNode(chId, depth + 1);
      }
    }

    if (roots.length > 0 && roots.length < orderedPoints.length) {
      for (const r of roots) {
        buildNode(r.modelId, 0);
      }
    } else {
      // Flat diagram or cycle
      for (const pt of orderedPoints) {
        hierarchy.push({ depth: 0, text: pt.text });
      }
    }

    return {
      points: orderedPoints.map((p) => p.text),
      hierarchy,
    };
  } catch {
    return null;
  }
}

/**
 * Deep structural PPTX parser using fast-xml-parser.
 * Follows ECMA-376 PresentationML standards to resolve presentation relationships,
 * slide sequence, shapes, tables, SmartArt, and embedded media.
 */
export function parsePptxStructure(buffer) {
  const files = unzipSync(new Uint8Array(buffer));

  // 1. Resolve canonical slide ordering from presentation.xml.rels
  const presXml = files['ppt/presentation.xml'] ? strFromU8(files['ppt/presentation.xml']) : '';
  const presRelsXml = files['ppt/_rels/presentation.xml.rels']
    ? strFromU8(files['ppt/_rels/presentation.xml.rels'])
    : '';

  const relMap = new Map();
  if (presRelsXml) {
    try {
      const parsedRels = xmlParser.parse(presRelsXml);
      for (const r of toArray(parsedRels?.Relationships?.Relationship)) {
        if (r && r['@_Id'] && r['@_Target']) {
          relMap.set(r['@_Id'], r['@_Target']);
        }
      }
    } catch {}
  }

  const canonicalSlides = [];
  if (presXml) {
    try {
      const parsedPres = xmlParser.parse(presXml);
      const sldIdList = toArray(parsedPres?.['p:presentation']?.['p:sldIdLst']?.['p:sldId']);
      for (let i = 0; i < sldIdList.length; i++) {
        const s = sldIdList[i];
        const rId = s?.['@_r:id'];
        let target = relMap.get(rId);
        if (target) {
          target = target.replace(/\\/g, '/');
          if (!target.startsWith('ppt/')) target = 'ppt/' + target.replace(/^\//, '');
          if (files[target]) {
            canonicalSlides.push({ slideNum: i + 1, path: target, rId });
          }
        }
      }
    } catch {}
  }

  // Fallback if presentation.xml was corrupt or missing
  if (canonicalSlides.length === 0) {
    const slideNames = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    slideNames.sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/)[1]);
      const nb = Number(b.match(/slide(\d+)\.xml$/)[1]);
      return na - nb;
    });
    slideNames.forEach((path, i) => {
      canonicalSlides.push({ slideNum: i + 1, path, rId: `fallback_${i + 1}` });
    });
  }

  if (canonicalSlides.length === 0) {
    throw new Error('No slides found in the PowerPoint file — it may be corrupt or use an unsupported format');
  }

  // 2. Pre-calculate global image frequency across presentation to identify template logos
  const imageSlideFrequency = new Map(); // mediaTarget -> count of slides it appears on
  for (const s of canonicalSlides) {
    const slideFilename = s.path.split('/').pop();
    const relsKey = `ppt/slides/_rels/${slideFilename}.rels`;
    if (files[relsKey]) {
      try {
        const relsData = xmlParser.parse(strFromU8(files[relsKey]));
        const rList = toArray(relsData?.Relationships?.Relationship);
        const seenInSlide = new Set();
        for (const r of rList) {
          const type = r?.['@_Type'] || '';
          const target = r?.['@_Target'] || '';
          if (type.includes('image') && target) {
            const cleanTarget = target.replace(/^\.\.\/media\//, 'ppt/media/').replace(/^\/?media\//, 'ppt/media/');
            if (!seenInSlide.has(cleanTarget)) {
              seenInSlide.add(cleanTarget);
              imageSlideFrequency.set(cleanTarget, (imageSlideFrequency.get(cleanTarget) || 0) + 1);
            }
          }
        }
      } catch {}
    }
  }

  const templateThreshold = Math.max(3, Math.ceil(canonicalSlides.length * 0.35));

  // 3. Process each slide
  const processedSlides = [];
  let totalContentImages = 0;
  let totalDecorativeImages = 0;

  for (const s of canonicalSlides) {
    const slideXml = strFromU8(files[s.path]);
    const slideFilename = s.path.split('/').pop();
    const relsKey = `ppt/slides/_rels/${slideFilename}.rels`;

    // Slide relationships map
    const slideRelMap = new Map();
    let diagramRelPath = null;

    if (files[relsKey]) {
      try {
        const relsData = xmlParser.parse(strFromU8(files[relsKey]));
        for (const r of toArray(relsData?.Relationships?.Relationship)) {
          if (r && r['@_Id'] && r['@_Target']) {
            slideRelMap.set(r['@_Id'], {
              target: r['@_Target'],
              type: r['@_Type'] || '',
            });
            if (r['@_Type']?.includes('diagramData') || r['@_Target']?.includes('diagrams/data')) {
              diagramRelPath = r['@_Target'];
            }
          }
        }
      } catch {}
    }

    // Collect shapes and graphic frames
    const collected = {
      shapes: [],
      tables: [],
      pictureShapes: [],
    };

    try {
      const parsedSlide = xmlParser.parse(slideXml);
      const spTree = parsedSlide?.['p:sld']?.['p:cSld']?.['p:spTree'];
      if (spTree) {
        traverseShapeTree(spTree, collected);
      }
    } catch {}

    // Fallback: if no shapes/tables were found via standard spTree (e.g. simplified XML in test fixtures or non-standard wrappers)
    if (collected.shapes.length === 0 && collected.tables.length === 0) {
      const pMatches = [...slideXml.matchAll(/<a:p[\s>]([\s\S]*?)<\/a:p>/g)];
      if (pMatches.length > 0) {
        const paras = [];
        for (const pm of pMatches) {
          const tMatches = [...pm[1].matchAll(/<a:t[\s>]([\s\S]*?)<\/a:t>/g)];
          const txt = tMatches.map((tm) => decodeXmlEntities(tm[1])).join('').trim();
          if (txt && !isPlaceholderGibberish(txt)) {
            paras.push({ text: txt, isBullet: false });
          }
        }
        if (paras.length > 0) {
          collected.shapes.push({
            name: 'FallbackShape',
            phType: null,
            x: 0,
            y: 0,
            cx: 0,
            cy: 0,
            paragraphs: paras,
          });
        }
      } else {
        const tMatches = [...slideXml.matchAll(/<a:t[\s>]([\s\S]*?)<\/a:t>/g)];
        const txt = tMatches.map((tm) => decodeXmlEntities(tm[1])).join(' ').trim();
        if (txt && !isPlaceholderGibberish(txt)) {
          collected.shapes.push({
            name: 'FallbackShape',
            phType: null,
            x: 0,
            y: 0,
            cx: 0,
            cy: 0,
            paragraphs: [{ text: txt, isBullet: false }],
          });
        }
      }
    }

    // Title detection:
    // Priority 1: <p:ph type="title"> or <p:ph type="ctrTitle"> whose text is not gibberish
    // Priority 2: Topmost shape (lowest y coordinate, y < 1,600,000 EMUs), short non-gibberish text
    // Fallback: null
    let detectedTitle = null;
    const bodyParagraphs = [];

    for (const sp of collected.shapes) {
      const fullShapeText = sp.paragraphs.map((p) => p.text).join(' ').trim();
      if (!fullShapeText) continue;

      if (isPlaceholderGibberish(fullShapeText)) {
        // Suppress placeholder text completely
        continue;
      }

      if ((sp.phType === 'title' || sp.phType === 'ctrTitle') && !detectedTitle) {
        detectedTitle = fullShapeText;
      } else {
        // Check geometry: if at the top of the slide (y < 1.6M EMUs / approx 1.75in) and concise
        const yCoord = sp.y != null ? sp.y : 99999999;
        if (!detectedTitle && yCoord < 1600000 && fullShapeText.length <= 90 && !/[.:]$/.test(fullShapeText)) {
          detectedTitle = fullShapeText;
        } else {
          // Regular body paragraph(s)
          for (const p of sp.paragraphs) {
            if (!isPlaceholderGibberish(p.text)) {
              bodyParagraphs.push(p);
            }
          }
        }
      }
    }

    // Resolve Images
    const slideImages = [];
    for (const pic of collected.pictureShapes) {
      const relInfo = slideRelMap.get(pic.embedId);
      if (!relInfo) continue;

      let mediaPath = relInfo.target.replace(/^\.\.\//, 'ppt/').replace(/^\/?media\//, 'ppt/media/');
      if (!mediaPath.startsWith('ppt/')) mediaPath = 'ppt/' + mediaPath;

      const mediaFileBuf = files[mediaPath];
      const filename = mediaPath.split('/').pop();
      const ext = filename.split('.').pop()?.toLowerCase() || 'png';
      const sizeBytes = mediaFileBuf ? mediaFileBuf.length : 0;

      const widthPt = pic.cx != null ? Math.round(pic.cx / 12700) : null;
      const heightPt = pic.cy != null ? Math.round(pic.cy / 12700) : null;
      const xPt = pic.x != null ? Math.round(pic.x / 12700) : null;
      const yPt = pic.y != null ? Math.round(pic.y / 12700) : null;

      // Classify decorative vs content image
      const freq = imageSlideFrequency.get(mediaPath) || 1;
      const isTemplateLogo = freq >= templateThreshold;
      const isSmallIcon = ((widthPt != null && widthPt < 90) || (heightPt != null && heightPt < 90)) && sizeBytes < 10000;
      const isDecorative = isTemplateLogo || isSmallIcon;
      const isContent = !isDecorative && (sizeBytes >= 10000 || (widthPt != null && widthPt >= 120 && heightPt != null && heightPt >= 80 && sizeBytes >= 2000));

      if (isContent) totalContentImages++;
      else totalDecorativeImages++;

      slideImages.push({
        relId: pic.embedId,
        filename,
        mediaPath,
        ext,
        mimeType: ext === 'svg' ? 'image/svg+xml' : ext === 'jpeg' || ext === 'jpg' ? 'image/jpeg' : `image/${ext}`,
        sizeBytes,
        widthPt,
        heightPt,
        xPt,
        yPt,
        name: pic.name,
        altText: pic.desc,
        isDecorative,
        isContent,
        buffer: mediaFileBuf ? Buffer.from(mediaFileBuf) : null,
      });
    }

    // Also pick up any images from rels that weren't in <p:pic> (e.g. background shapes)
    for (const [rId, relInfo] of slideRelMap.entries()) {
      if (relInfo.type.includes('image') && !slideImages.some((img) => img.relId === rId)) {
        let mediaPath = relInfo.target.replace(/^\.\.\//, 'ppt/').replace(/^\/?media\//, 'ppt/media/');
        if (!mediaPath.startsWith('ppt/')) mediaPath = 'ppt/' + mediaPath;
        const filename = mediaPath.split('/').pop();
        const ext = filename.split('.').pop()?.toLowerCase() || 'png';
        const sizeBytes = files[mediaPath]?.length || 0;
        const freq = imageSlideFrequency.get(mediaPath) || 1;
        const isDecorative = freq >= templateThreshold || sizeBytes < 6000;

        slideImages.push({
          relId: rId,
          filename,
          mediaPath,
          ext,
          mimeType: ext === 'svg' ? 'image/svg+xml' : ext === 'jpeg' || ext === 'jpg' ? 'image/jpeg' : `image/${ext}`,
          sizeBytes,
          widthPt: null,
          heightPt: null,
          xPt: null,
          yPt: null,
          isDecorative,
          isContent: !isDecorative,
          buffer: files[mediaPath] ? Buffer.from(files[mediaPath]) : null,
        });
      }
    }

    // Resolve SmartArt Diagrams
    const diagrams = [];
    if (diagramRelPath) {
      let targetPath = diagramRelPath.replace(/^\.\.\//, 'ppt/');
      if (files[targetPath]) {
        const dgmData = parseSmartArtDiagram(strFromU8(files[targetPath]));
        if (dgmData) diagrams.push(dgmData);
      }
    }

    // Check if there are diagram data files not explicitly captured in slide rels
    // (e.g. ppt/diagrams/data1.xml, data2.xml mapped via layout)
    if (diagrams.length === 0) {
      for (const [rId, relInfo] of slideRelMap.entries()) {
        if (relInfo.target.includes('diagrams/layout') || relInfo.target.includes('diagrams/data')) {
          const numMatch = relInfo.target.match(/(\d+)\.xml/);
          if (numMatch) {
            const dataFile = `ppt/diagrams/data${numMatch[1]}.xml`;
            if (files[dataFile]) {
              const dgmData = parseSmartArtDiagram(strFromU8(files[dataFile]));
              if (dgmData) diagrams.push(dgmData);
            }
          }
        }
      }
    }

    // Assemble raw clean text for this slide
    const textPieces = [];
    if (detectedTitle) textPieces.push(detectedTitle);
    for (const p of bodyParagraphs) textPieces.push(p.text);
    for (const t of collected.tables) {
      for (const row of t) textPieces.push(row.join(' '));
    }
    for (const d of diagrams) {
      textPieces.push(d.points.join(' '));
    }

    const cleanJoinedText = textPieces.join('\n').trim();
    const hasContent = cleanJoinedText.length > 0 || slideImages.some((img) => img.isContent);

    processedSlides.push({
      page: s.slideNum,
      slidePath: s.path,
      title: detectedTitle,
      paragraphs: bodyParagraphs,
      tables: collected.tables,
      diagrams,
      images: slideImages,
      hasContent,
      rawText: cleanJoinedText,
    });
  }

  return {
    pageCount: canonicalSlides.length,
    slides: processedSlides,
    mediaInventory: {
      totalImages: totalContentImages + totalDecorativeImages,
      contentImages: totalContentImages,
      decorativeImages: totalDecorativeImages,
    },
  };
}

/**
 * Standard StudyFlow extract interface for PPTX documents.
 * Produces backwards-compatible { pages: [{ page, text }], pageCount, metadata }.
 */
export function extractPptx(buffer) {
  const structure = parsePptxStructure(buffer);
  const pages = structure.slides.map((s) => {
    const text = s.rawText || (s.title ? s.title : '');
    return {
      page: s.page,
      text,
    };
  });

  return {
    pages,
    pageCount: structure.pageCount,
    metadata: {
      mediaInventory: structure.mediaInventory,
      slidesWithTables: structure.slides.filter((s) => s.tables.length > 0).length,
      slidesWithDiagrams: structure.slides.filter((s) => s.diagrams.length > 0).length,
      slidesWithContentImages: structure.slides.filter((s) => s.images.some((i) => i.isContent)).length,
    },
  };
}
//
