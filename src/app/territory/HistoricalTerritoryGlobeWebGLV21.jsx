'use client';

import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {geoArea,geoCentroid,geoEquirectangular,geoPath} from 'd3-geo';
import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {CSS2DObject,CSS2DRenderer} from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import {LineSegments2} from 'three/examples/jsm/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import {LineMaterial} from 'three/examples/jsm/lines/LineMaterial.js';
import {POLITY_TRANSITION_YEARS,TERRITORY_MAX_YEAR,TERRITORY_MIN_YEAR,territoryPeriodAt} from './territoryChronology';
import {territoryDateUrl, territoryMonthEnd} from './territoryQueryDate';
import {modernClaimDisclosure} from './historicalGeometryCaveats.mjs';
import {fetchMonthIndex} from './monthIndexPayload.mjs';
import {TERRITORY_PLACES} from './territoryPlaces';
import styles from './territory-webgl.module.css';
import {HistoricalTerritoryFlatMap} from './HistoricalTerritoryFlatMap';
import {fillProjectedFeature} from './globeTextureFill.mjs';
import {boundaryGrid,boundaryMidpointLongitude,nearBoundary} from './antimeridianBoundaryMath.mjs';
import {createGlobeTextureLoadGuard} from './globeTextureLoadGuard.mjs';
import {observeMountedGlobeVisibility,scheduleMountedGlobeResize} from './globeDeferredResize.mjs';
import {createTimelineScrollGate,shouldHandleTimelineWheel} from './timelineScrollGate.mjs';
import {isRussianWorldFeature,worldBackgroundTransitionPhase,worldRussiaBackgroundIdentityKey} from './worldRussiaFeatureFilter.mjs';
import {worldHistoricalContextCaveat,worldHistoricalContextCompactCaveat} from './worldHistoricalContextCaveat.mjs';

const TWO_PI=Math.PI*2;
const MAX_FEATURE_AREA=2.2;
const YEAR_PX=6;
// The ruler is centered inside its own scroll viewport, not the browser window.
// Timeline cards have horizontal margins (16px desktop / 12px mobile).
const TIMELINE_SPAN_PX=(TERRITORY_MAX_YEAR-TERRITORY_MIN_YEAR)*YEAR_PX;
const MONTH_LABELS=['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'];
const COUNTRY_PALETTE=['#9a5f55','#7f8e5e','#6f7fa4','#b3874f','#568490','#8e6f4d','#638a70','#956371','#76679a','#6f8d89','#a26e4e','#728c56','#8c6f96','#a17f5a'];
const RIVER_COLORS=[0x6f9eaa,0x82a8af,0x91adb1];
const CAPITAL_DISTANCE=1.105;
const CITY_DISTANCE=1.055;

const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const yearPart=v=>{const m=String(v??'').match(/-?\d{3,4}/);return m?Number(m[0]):null};
const reverseRing=r=>[...r].reverse();
function normalizeFeature(f){if(!f?.geometry||!['Polygon','MultiPolygon'].includes(f.geometry.type))return null;let n=f;if(geoArea(n)>TWO_PI){const g=f.geometry.type==='Polygon'?{type:'Polygon',coordinates:f.geometry.coordinates.map(reverseRing)}:{type:'MultiPolygon',coordinates:f.geometry.coordinates.map(p=>p.map(reverseRing))};n={...f,geometry:g}}const a=geoArea(n);return Number.isFinite(a)&&a>0&&a<=MAX_FEATURE_AREA?n:null}
function normalizeCollection(c){return{...c,features:(c?.features??[]).map(normalizeFeature).filter(Boolean)}}
function featureName(f){const p=f?.properties??{};return[p.NAME_RU,p.name_ru,p.RU_NAME,p.NAME,p.name,p.ADMIN,p.entity,p.polity,p.ABBREVN,p.SUBJECTO,p.PARTOF].find(x=>typeof x==='string'&&x.trim())?.trim()??''}
function featureSetKey(features){return(features??[]).map(f=>`${featureName(f)}:${yearPart(f?.properties?.start_date)??''}:${yearPart(f?.properties?.end_date)??''}`).join('|')}
function countryColor(f,i=0){const name=featureName(f);let h=23+i*17;for(let k=0;k<name.length;k++)h=((h<<5)-h+name.charCodeAt(k))|0;return COUNTRY_PALETTE[Math.abs(h)%COUNTRY_PALETTE.length]}
function validAt(f,y){const s=yearPart(f?.properties?.start_date),e=yearPart(f?.properties?.end_date);return(s===null||y>=s)&&(e===null||y<=e)}
function selectRussia(c,y){
  if(!c?.features?.length)return[];
  // Never combine successive whole-state snapshots that overlap in time.
  // Keep every polygon belonging to the most recent matching dated interval.
  // A feature whose interval has expired is not evidence of a border at y.
  const eligible=c.features.filter(f=>validAt(f,y));
  if(!eligible.length)return[];
  const dated=eligible.filter(f=>yearPart(f.properties?.start_date)!==null&&yearPart(f.properties?.end_date)!==null);
  if(!dated.length)return eligible;
  const latestStart=Math.max(...dated.map(f=>yearPart(f.properties.start_date)));
  const latest=dated.filter(f=>yearPart(f.properties.start_date)===latestStart);
  const latestEnd=Math.max(...latest.map(f=>yearPart(f.properties.end_date)));
  return latest.filter(f=>yearPart(f.properties.end_date)===latestEnd);
}
function latLonVector(lat,lon,r=1){const p=lat*Math.PI/180,l=lon*Math.PI/180;return new THREE.Vector3(Math.cos(p)*Math.cos(l),Math.sin(p),-Math.cos(p)*Math.sin(l)).multiplyScalar(r)}
function labelVisibleFromCamera(point,cameraPosition,radius=1.007){const vx=point.x-cameraPosition.x,vy=point.y-cameraPosition.y,vz=point.z-cameraPosition.z,targetDistance=Math.hypot(vx,vy,vz);if(targetDistance<=0)return true;const dx=vx/targetDistance,dy=vy/targetDistance,dz=vz/targetDistance,b=cameraPosition.x*dx+cameraPosition.y*dy+cameraPosition.z*dz,c=cameraPosition.lengthSq()-radius*radius,disc=b*b-c;if(disc<=0)return true;const hit=-b-Math.sqrt(disc);return!(hit>0&&hit<targetDistance-.004)}
function polygonRings(f){return f.geometry.type==='Polygon'?f.geometry.coordinates:f.geometry.coordinates.flat()}
function lineStrings(f){if(!f?.geometry)return[];if(f.geometry.type==='LineString')return[f.geometry.coordinates];if(f.geometry.type==='MultiLineString')return f.geometry.coordinates;return[]}
function canonicalSegmentKey(a,b){const q=p=>`${Math.round(Number(p[0])*1e5)},${Math.round(Number(p[1])*1e5)}`,ka=q(a),kb=q(b);return ka<kb?`${ka}|${kb}`:`${kb}|${ka}`}
function buildPolygonSegments(features,radius=1.00012,excludeNearFeatures=null){const pos=[],seen=new Set(),excludeGrid=excludeNearFeatures?.length?boundaryGrid(excludeNearFeatures):null;for(const f of features??[])for(const ring of polygonRings(f)){if(!Array.isArray(ring)||ring.length<2)continue;const step=Math.max(1,Math.ceil(ring.length/1800));for(let i=0;i<ring.length-1;i+=step){const a=ring[i],b=ring[Math.min(i+step,ring.length-1)];if(!a||!b)continue;const key=canonicalSegmentKey(a,b);if(seen.has(key))continue;const midLon=boundaryMidpointLongitude(Number(a[0]),Number(b[0])),midLat=(Number(a[1])+Number(b[1]))/2;if(excludeGrid&&(nearBoundary(midLon,midLat,excludeGrid)||nearBoundary(Number(a[0]),Number(a[1]),excludeGrid)||nearBoundary(Number(b[0]),Number(b[1]),excludeGrid)))continue;seen.add(key);const p1=latLonVector(a[1],a[0],radius),p2=latLonVector(b[1],b[0],radius);pos.push(p1.x,p1.y,p1.z,p2.x,p2.y,p2.z)}}return pos}
function riverTier(f){const rank=Number(f?.properties?.scalerank);if(Number.isFinite(rank)&&rank<=4)return 0;if(Number.isFinite(rank)&&rank<=6)return 1;return 2}
function buildRiverBuckets(collection,radius=1.00028){const buckets=[[],[],[]];for(const f of collection?.features??[]){const tier=riverTier(f),target=buckets[tier];for(const line of lineStrings(f)){if(!Array.isArray(line)||line.length<2)continue;const baseStep=tier===0?1:tier===1?2:4;const step=Math.max(baseStep,Math.ceil(line.length/(tier===0?1500:tier===1?1000:620)));for(let i=0;i<line.length-1;i+=step){const a=line[i],b=line[Math.min(i+step,line.length-1)];if(!a||!b)continue;const p1=latLonVector(a[1],a[0],radius),p2=latLonVector(b[1],b[0],radius);target.push(p1.x,p1.y,p1.z,p2.x,p2.y,p2.z)}}}return buckets}
function buildVerifiedBoundarySegments(collection,radius=1.00062){const pos=[];for(const f of collection?.features??[])for(const line of lineStrings(f)){if(!Array.isArray(line)||line.length<2)continue;for(let i=0;i<line.length-1;i++){const a=line[i],b=line[i+1];if(!a||!b)continue;const p1=latLonVector(a[1],a[0],radius),p2=latLonVector(b[1],b[0],radius);pos.push(p1.x,p1.y,p1.z,p2.x,p2.y,p2.z)}}return pos}
function makeWideLines(positions,color,linewidth,opacity,kind='wide',tier=null){const g=new LineSegmentsGeometry();g.setPositions(positions);const m=new LineMaterial({color,linewidth,transparent:true,opacity,depthWrite:false,depthTest:true});m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-1.5;const line=new LineSegments2(g,m);line.computeLineDistances();line.userData={kind,tier};return{line,material:m,geometry:g}}
function makeThinLines(positions,color,opacity,tier){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));const m=new THREE.LineBasicMaterial({color,transparent:true,opacity,depthWrite:false,depthTest:true});m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-1;const line=new THREE.LineSegments(g,m);line.userData={kind:'river',tier};return{line,material:m,geometry:g}}
function buildStateTexture(world, russiaFeatures, width=4096, year=null, month=null, provisional=false) {
  const height = Math.round(width / 2);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const projection = geoEquirectangular()
    .translate([width / 2, height / 2])
    .scale(width / TWO_PI)
    .precision(.22);
  // geoPath clips polygons at ±180° and preserves holes. The former
  // raw-vertex Path2D renderer connected Chukotka's +179°/-179° edges
  // across the entire world texture, inventing a filled territorial band.
  const path = geoPath(projection, ctx);
  ctx.clearRect(0, 0, width, height);
  (world?.features ?? []).filter(f => !isRussianWorldFeature(f,year,month))
    .forEach((feature, i) => fillProjectedFeature(ctx, path, feature, countryColor(feature, i), .84));
  for (const feature of russiaFeatures ?? []) {
    fillProjectedFeature(ctx, path, feature, '#78905f', .94);
    // Use the same visual language as the flat map: a dashed perimeter
    // distinguishes provisional reconstructions from internally audited data.
    ctx.beginPath();
    path(feature);
    ctx.strokeStyle = provisional ? '#e8bc72' : '#efcf75';
    ctx.lineWidth = width >= 4096 ? 2.7 : 2.2;
    ctx.setLineDash(provisional ? [7, 5] : []);
    ctx.globalAlpha = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
function monochromeTexture(sourceTexture,renderer,maxWidth){const image=sourceTexture.image;if(!image)return sourceTexture;const srcW=image.width||maxWidth,srcH=image.height||Math.round(srcW/2),width=Math.min(maxWidth,srcW),height=Math.max(1,Math.round(width*srcH/srcW));const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.filter='grayscale(100%) sepia(7%) saturate(46%) contrast(121%) brightness(101%)';ctx.drawImage(image,0,0,width,height);ctx.filter='none';const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;t.generateMipmaps=true;t.anisotropy=Math.min(16,renderer.capabilities.getMaxAnisotropy());t.needsUpdate=true;sourceTexture.dispose();return t}
function makeCountryLabel(feature){const name=featureName(feature);if(!name)return null;const c=geoCentroid(feature);if(!Number.isFinite(c?.[0])||!Number.isFinite(c?.[1]))return null;const area=geoArea(feature);if(!Number.isFinite(area)||area<=0)return null;const el=document.createElement('div');el.textContent=name;const size=clamp(10+Math.sqrt(area)*12,11,17);el.style.cssText=`white-space:nowrap;font:600 ${size}px/1.05 Georgia,serif;letter-spacing:.025em;color:rgba(241,236,220,.84);text-shadow:0 1px 2px #061014,0 0 5px rgba(3,10,13,.9);transform:translate(-50%,-50%);pointer-events:none;user-select:none`;const obj=new CSS2DObject(el);obj.visible=false;obj.position.copy(latLonVector(c[1],c[0],1.023));obj.userData={area,kind:'country'};return obj}
function makeCityLabel(place){const el=document.createElement('div');el.textContent=`${place.kind==='capital'?'★':'•'} ${place.name}`;el.style.cssText='white-space:nowrap;font:600 13px/1 Georgia,serif;color:#eee8d8;text-shadow:0 1px 2px #080b0b,0 0 5px #080b0b;transform:translate(8px,-50%);pointer-events:none;user-select:none';if(place.kind==='capital')el.style.color='#e2d3a8';const obj=new CSS2DObject(el);obj.visible=false;obj.position.copy(latLonVector(place.lat,place.lon,1.027));obj.userData={place,kind:'city'};return obj}
function snapshotAt(index,year){const list=index?.snapshots??[];if(!list.length)return null;let snap=list[0];for(const item of list){if(item.year<=year)snap=item;else break}return snap}
function historyMonthKey(year,month){return `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}`}
function monthStateAt(index,year,month){if(!index?.months?.length)return null;const key=historyMonthKey(year,month),min=index.minMonth;if(/^\d{4}-\d{2}$/.test(min??'')){const minYear=Number(min.slice(0,4)),minMonth=Number(min.slice(5,7)),offset=(year-minYear)*12+(month-minMonth),item=index.months[offset];if(item?.month===key)return item}return index.months.find(item=>item.month===key)??null}
function activeVerifiedBoundaryEntries(index,year,month,polityId){
  const date=territoryMonthEnd(year,month);
  return (index?.entries??[]).filter(item=>item.polityId===polityId&&item.reviewStatus==='geometry-verified'
    &&item.effectiveFrom<=date&&(!item.effectiveTo||item.effectiveTo>=date));
}
function useHistoricalData(year,month,polityId){const[index,setIndex]=useState(null),[monthIndex,setMonthIndex]=useState(null),[boundaryIndex,setBoundaryIndex]=useState(null),[historyState,setHistoryState]=useState(null),[world,setWorld]=useState(null),[worldYear,setWorldYear]=useState(null),[russia,setRussia]=useState(null),[rivers,setRivers]=useState(null),[verifiedBoundaries,setVerifiedBoundaries]=useState([]);const wc=useRef(new Map),rc=useRef(new Map),bc=useRef(new Map);const[loadedMonthKey,setLoadedMonthKey]=useState(null),[loadedBoundaryKey,setLoadedBoundaryKey]=useState(null),[loadedWorldFile,setLoadedWorldFile]=useState(null);const activeKey=historyMonthKey(year,month);const worldSnapshot=snapshotAt(index,year),worldSnapshotFile=worldSnapshot?.file??null,worldSnapshotYear=worldSnapshot?.year??null;useEffect(()=>{const base=process.env.NEXT_PUBLIC_BASE_PATH??'',c=new AbortController();fetch(`${base}/data/territory/world-history/index.json`,{signal:c.signal}).then(r=>{if(!r.ok)throw new Error(`World index HTTP ${r.status}`);return r.json()}).then(a=>{if(!c.signal.aborted)setIndex(a)}).catch(()=>{});fetchMonthIndex(base,c.signal).then(h=>{if(!c.signal.aborted)setMonthIndex(h)}).catch(()=>{if(!c.signal.aborted)setMonthIndex(false)});fetch(`${base}/data/history-core/generated/verified-boundaries.json`,{signal:c.signal,cache:'force-cache'}).then(r=>r.ok?r.json():null).then(vb=>{if(!c.signal.aborted)setBoundaryIndex(vb)}).catch(()=>{});fetch(`${base}/data/territory/hydro/rivers_50m.geojson`,{signal:c.signal,cache:'force-cache'}).then(r=>r.ok?r.json():null).then(rv=>{if(!c.signal.aborted)setRivers(rv)}).catch(()=>{});return()=>c.abort()},[]);useEffect(()=>{
  if(!worldSnapshotFile)return;
  const cached=wc.current.get(worldSnapshotFile);
  if(cached){
    setWorld(cached);
    setWorldYear(worldSnapshotYear);
    setLoadedWorldFile(worldSnapshotFile);
    return;
  }
  const base=process.env.NEXT_PUBLIC_BASE_PATH??'',c=new AbortController();
  fetch(`${base}/data/territory/world-history/${worldSnapshotFile}`,{signal:c.signal,cache:'force-cache'})
    .then(r=>{if(!r.ok)throw new Error(`Historical world snapshot HTTP ${r.status}`);return r.json()})
    .then(normalizeCollection)
    .then(d=>{
      if(!d?.features?.length)throw new Error('Historical world snapshot has no polygon features');
      if(!c.signal.aborted){
        wc.current.set(worldSnapshotFile,d);
        setWorld(d);
        setWorldYear(worldSnapshotYear);
        setLoadedWorldFile(worldSnapshotFile);
      }
    }).catch(()=>{});
  return()=>c.abort();
},[worldSnapshotFile,worldSnapshotYear]);useEffect(()=>{
  const base=process.env.NEXT_PUBLIC_BASE_PATH??'',c=new AbortController();
  // A pending index is not evidence that the selected month lacks geometry.
  if(monthIndex===null)return()=>c.abort();
  const canonical=monthStateAt(monthIndex,year,month);
  // Keep the canonical History Core status/source untouched in the materialized
  // index. The public globe can show an attributed provisional alternative,
  // but its actual *displayed* status must never masquerade as verified.
  const displayed=canonical?.displayGeometryFile?{
    ...canonical,
    underlyingHistoryCoreStatus:canonical.status,
    underlyingHistoryCoreGeometryFile:canonical.geometryFile,
    geometryFile:canonical.displayGeometryFile,
    status:canonical.displayStatus,
    confidence:canonical.displayConfidence,
    sourceAttribution:canonical.displaySourceAttribution,
    sourceUrl:canonical.displaySourceUrl,
    sourceLicense:canonical.displaySourceLicense,
    sourceCertainty:canonical.displaySourceCertainty,
    sourceIntervals:canonical.displaySourceIntervals ?? [],
    sourceWarning:canonical.displayWarning ?? null,
    // The visible outline is a provisional alternative: surface the dating
    // caveat of that outline rather than the canonical audited geometry.
    forwardProxy:canonical.displayForwardProxy === true,
    expiredProxy:canonical.displayExpiredProxy === true,
    isAlternativeReconstruction:true,
  }:canonical;
  const failClosed=()=>{if(!c.signal.aborted){setRussia(null);setHistoryState(null);setLoadedMonthKey(activeKey)}};
  // Reuse a dated, explicitly unreviewed CC BY archival snapshot when a
  // materialized polygon is absent or its file fails to load. Never substitute
  // an undated whole-state archive or a differently licensed OHM capture.
  const tryDatedArchive=async()=>{
    const archiveByPolity={
      'kievan-rus':'kievan-rus',
      'grand-vladimir':'grand-vladimir',
      'russian-empire':'russian-empire',
      'ussr':'ussr',
    };
    const archiveName=archiveByPolity[polityId];
    if(!archiveName)return false;
    const file=`data/territory/archive/${archiveName}.geojson`;
    const loadArchive=async()=>{
      const response=await fetch(`${base}/${file}`,{signal:c.signal,cache:'force-cache'});
      if(!response.ok)throw new Error(`Archive HTTP ${response.status}`);
      const archive=await response.json();
      const eligible=(archive.features??[]).filter(feature=>{
        const p=feature.properties??{};
        const start=Number(p.start_date),end=Number(p.end_date);
        return Array.isArray(p.source_ids)&&p.source_ids.includes('capture:cliopatria-v0.2.0')
          &&Number.isFinite(start)&&Number.isFinite(end)&&start<=year&&year<=end;
      });
      // Archive snapshots may overlap in time. Never union two successive
      // whole-state outlines: doing so invents territory absent from the newer
      // reconstruction. Keep all component polygons of the latest-started
      // snapshot, but no polygons from earlier overlapping snapshots.
      const latestStart=eligible.length?Math.max(...eligible.map(feature=>Number(feature.properties.start_date))):null;
      const latestEnd=eligible.filter(feature=>Number(feature.properties.start_date)===latestStart).reduce((end,feature)=>Math.max(end,Number(feature.properties.end_date)),-Infinity);
      // Prefer the latest ending snapshot among equal start dates, matching
      // selectRussia. An earlier ending snapshot must not hide later coverage.
      // Keep every disjoint polygon belonging to the selected dated snapshot.
      const features=eligible.filter(feature=>Number(feature.properties.start_date)===latestStart&&Number(feature.properties.end_date)===latestEnd);
      if(!features.length)return false;
      const collection=normalizeCollection({type:'FeatureCollection',features});
      if(!collection.features.length)return false;
      if(!c.signal.aborted){
        setRussia(collection);
        setHistoryState({
          ...canonical,
          month:activeKey,
          polityId,
          status:'provisional',
          sourceCertainty:null,
          sourceIntervals:[{start:String(latestStart),end:String(latestEnd)}],
          forwardProxy:false,
          expiredProxy:false,
          confidence:'unreviewed',
          sourceAttribution:'Cliopatria / Seshat Global History Databank (CC BY 4.0)',
          sourceUrl:'https://github.com/Seshat-Global-History-Databank/cliopatria',
          sourceLicense:'CC BY 4.0',
          sourceWarning:`Архивная реконструкция за ${latestStart}–${latestEnd} гг. (не помесячная граница). Контур не прошёл независимую историческую проверку.`,
          isAlternativeReconstruction:true,
          geometryFile:file,
        });
        setLoadedMonthKey(activeKey);
      }
      return true;
    };
    return loadArchive();
  };
  if(!displayed?.geometryFile){
    setLoadedMonthKey(null);
    tryDatedArchive().then(ok=>{if(!ok)failClosed()}).catch(failClosed);
    return()=>c.abort();
  }
  setLoadedMonthKey(null);
  const load=async(state)=>{
    const file=String(state.geometryFile).replace(/^\/+/,''),key=`history:${file}`;
    let collection=rc.current.get(key);
    if(!collection){
      const response=await fetch(`${base}/${file}`,{signal:c.signal,cache:'force-cache'});
      if(!response.ok)throw new Error(`Historical polygon HTTP ${response.status}`);
      collection=normalizeCollection(await response.json());
      if(!collection?.features?.length)throw new Error('Historical polygon collection is empty');
      rc.current.set(key,collection);
    }
    if(!c.signal.aborted){
      setRussia(collection);
      setHistoryState(state);
      setLoadedMonthKey(activeKey);
    }
  };
  load(displayed).catch(()=>{
    // User must never see an empty globe solely because an optional alternative
    // reconstruction is missing. Fall back to the retained canonical state.
    if(canonical?.geometryFile&&canonical.geometryFile!==displayed.geometryFile){
      load({...canonical,displayAlternativeUnavailable:true}).catch(()=>{
        tryDatedArchive().then(ok=>{if(!ok)failClosed()}).catch(failClosed);
      });
    }else {
      // A missing generated GeoJSON must not leave a blank territory when an
      // exactly dated, properly attributed archived reconstruction exists.
      tryDatedArchive().then(ok=>{if(!ok)failClosed()}).catch(failClosed);
    }
  });
  return()=>c.abort();
},[monthIndex,polityId,year,month]);useEffect(()=>{const entries=activeVerifiedBoundaryEntries(boundaryIndex,year,month,polityId);if(!entries.length){setVerifiedBoundaries([]);setLoadedBoundaryKey(activeKey);return}const base=process.env.NEXT_PUBLIC_BASE_PATH??'',c=new AbortController();Promise.all(entries.map(async entry=>{const file=String(entry.geometryFile).replace(/^\/+/,''),key=`boundary:${file}`;let data=bc.current.get(key);if(!data){const r=await fetch(`${base}/${file}`,{signal:c.signal,cache:'force-cache'});if(!r.ok)throw new Error(`Verified boundary HTTP ${r.status}`);data=await r.json();bc.current.set(key,data)}return{entry,data}})).then(items=>{if(!c.signal.aborted){setVerifiedBoundaries(items);setLoadedBoundaryKey(activeKey)}}).catch(()=>{if(!c.signal.aborted){setVerifiedBoundaries([]);setLoadedBoundaryKey(activeKey)}});return()=>c.abort()},[boundaryIndex,polityId,year,month]);return{index,monthIndex,historyState:loadedMonthKey===activeKey?historyState:null,historyLoading:loadedMonthKey!==activeKey,world:loadedWorldFile===snapshotAt(index,year)?.file?world:null,worldYear:loadedWorldFile===snapshotAt(index,year)?.file?worldYear:null,russia:loadedMonthKey===activeKey?russia:null,rivers,verifiedBoundaries:loadedBoundaryKey===activeKey?verifiedBoundaries:[]}}

export function HistoricalTerritoryGlobeWebGLV21({initialYear=TERRITORY_MAX_YEAR,initialMonth=null}){
  const hostRef=useRef(null),sceneRef=useRef(null),timelineRef=useRef(null),timelineHostRef=useRef(null),renderRef=useRef(()=>{}),stateTextureRef=useRef(null),borderRef=useRef(null),riverRef=useRef(null),countryLabelsRef=useRef(null),cityLabelsRef=useRef(null),scrollFrame=useRef(null),timelineWheelRef=useRef(0),zoomIntentRef=useRef(false);
  const timelineScrollGateRef=useRef(null);
  if(!timelineScrollGateRef.current)timelineScrollGateRef.current=createTimelineScrollGate(YEAR_PX/2);
  // A year-only historical link means the end-of-year state, matching territoryPeriodAt.
  // For the current year, show the current month instead of a future state.
  const defaultMonth=clamp(Number(initialMonth??(initialYear===new Date().getFullYear()?new Date().getMonth()+1:12)),1,12);
  const[year,setYear]=useState(clamp(initialYear,TERRITORY_MIN_YEAR,TERRITORY_MAX_YEAR)),[month,setMonth]=useState(defaultMonth),[mode,setMode]=useState('states'),[fullscreen,setFullscreen]=useState(false),[mobile,setMobile]=useState(false),[projection,setProjection]=useState('globe'),[flatCamera,setFlatCamera]=useState({zoom:2.5,dx:0,dy:0});
  const [webglUnavailable,setWebglUnavailable]=useState(false);
  // The detailed inspection view retains sources and advanced controls without
  // forcing the default, map-first mobile view to display them over the globe.
  const [detailsView]=useState(()=>typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('details')==='1');
  const [yearDraft,setYearDraft]=useState(null);
  const previousDate=useRef({year,month});
  useEffect(()=>{
    if(previousDate.current.year===year&&previousDate.current.month===month)return;
    previousDate.current={year,month};
    const url=territoryDateUrl(window.location.href,year,month);
    window.history.replaceState(window.history.state,'',url);
  },[year,month]);
  const period=territoryPeriodAt(year,month),{index,historyState,historyLoading,world,worldYear,russia,rivers,verifiedBoundaries}=useHistoricalData(year,month,period.polityId),russiaFeatures=useMemo(()=>historyState?(russia?.features??[]):selectRussia(russia,year),[russia,year,historyState]),russiaKey=useMemo(()=>`${historyState?.geometryFile??'archive'}:${featureSetKey(russiaFeatures)}`,[russiaFeatures,historyState?.geometryFile]),verifiedBoundaryKey=useMemo(()=>verifiedBoundaries.map(item=>`${item.entry.id}:${item.entry.effectiveFrom}:${item.entry.track}`).join('|'),[verifiedBoundaries]),verifiedStateBoundaryCount=useMemo(()=>verifiedBoundaries.filter(item=>item.entry.track==='russian-legal-border').length,[verifiedBoundaries]),verifiedMaritimeCount=useMemo(()=>verifiedBoundaries.filter(item=>item.entry.track==='maritime-jurisdiction').length,[verifiedBoundaries]),verifiedDatumWarningCount=useMemo(()=>verifiedBoundaries.filter(item=>item.entry.displayDatumStatus==='source-geographic-untransformed').length,[verifiedBoundaries]);
  const activePlaces=useMemo(()=>TERRITORY_PLACES.filter(p=>(p.from??TERRITORY_MIN_YEAR)<=year&&(p.to??TERRITORY_MAX_YEAR)>=year),[year]);
  // Only documented within-year background transitions require rebuilding
  // expensive globe textures and labels when scrubbing between months.
  const backgroundPhase=worldBackgroundTransitionPhase(year,month);
  const backgroundIdentityKey=worldRussiaBackgroundIdentityKey(year,month);
  const snapshots=useMemo(()=>{const s=new Set(POLITY_TRANSITION_YEARS);for(const x of index?.snapshots??[])s.add(x.year);s.add(TERRITORY_MAX_YEAR);return[...s].filter(y=>y>=TERRITORY_MIN_YEAR&&y<=TERRITORY_MAX_YEAR).sort((a,b)=>a-b)},[index]);
  const ticks=useMemo(()=>{const out=[];for(let y=Math.ceil(TERRITORY_MIN_YEAR/10)*10;y<=TERRITORY_MAX_YEAR;y+=10)out.push(y);return out},[]);
  const eraOptions=useMemo(()=>{const years=[TERRITORY_MIN_YEAR,...POLITY_TRANSITION_YEARS,TERRITORY_MAX_YEAR].filter((y,i,a)=>a.indexOf(y)===i).sort((a,b)=>a-b);return years.map(y=>({year:y,label:territoryPeriodAt(y).shortLabel})).filter((x,i,a)=>i===0||x.label!==a[i-1].label)},[]);
  useEffect(()=>{const q=matchMedia('(max-width:720px)'),run=()=>setMobile(q.matches);run();q.addEventListener('change',run);return()=>q.removeEventListener('change',run)},[]);

  useEffect(()=>{
    const host=hostRef.current;if(!host)return;const compact=window.innerWidth<=720,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(compact?40:34,1,.005,100);camera.position.set(2.02,1.1,1.95);
    let renderer;
    try {
      renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'});
    } catch (error) {
      if (!/WebGL context/i.test(String(error?.message))) throw error;
      setWebglUnavailable(true);
      setProjection('flat');
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,compact?1.3:1.85));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.08;renderer.setClearColor(0x050a0c,1);renderer.domElement.dataset.territoryGlobe='true';host.appendChild(renderer.domElement);
    const labels=new CSS2DRenderer();labels.domElement.dataset.territoryLabels='true';labels.domElement.style.position='absolute';labels.domElement.style.inset='0';labels.domElement.style.pointerEvents='none';labels.domElement.style.overflow='hidden';host.appendChild(labels.domElement);
    const geometry=new THREE.SphereGeometry(1,compact?128:224,compact?80:144),baseMaterial=new THREE.MeshStandardMaterial({color:0x24302b,roughness:1,metalness:0,emissive:0x101713,emissiveIntensity:.22}),globe=new THREE.Mesh(geometry,baseMaterial);baseMaterial.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
float terrainLuma=dot(diffuseColor.rgb,vec3(0.299,0.587,0.114));
float waterSignal=(diffuseColor.b-diffuseColor.r)*0.9+(diffuseColor.g-diffuseColor.r)*0.25;
float waterMask=smoothstep(0.025,0.18,waterSignal);
float reliefValue=smoothstep(0.08,0.92,terrainLuma);
vec3 landTone=mix(vec3(0.055,0.065,0.050),vec3(0.46,0.405,0.285),reliefValue);
vec3 waterTone=mix(vec3(0.018,0.055,0.065),vec3(0.065,0.16,0.175),smoothstep(0.10,0.90,terrainLuma));
diffuseColor.rgb=mix(landTone,waterTone,waterMask);
diffuseColor.rgb=min(diffuseColor.rgb,vec3(0.54));`)};baseMaterial.customProgramCacheKey=()=>"terrain-v25-natural-earth-relief";scene.add(globe);
    const overlayMaterial=new THREE.MeshBasicMaterial({transparent:true,opacity:.46,depthWrite:false,depthTest:true}),overlayGeometry=new THREE.SphereGeometry(1.0003,compact?128:192,compact?80:128),overlay=new THREE.Mesh(overlayGeometry,overlayMaterial);overlayMaterial.polygonOffset=true;overlayMaterial.polygonOffsetFactor=-1;overlayMaterial.polygonOffsetUnits=-1;overlay.renderOrder=3;scene.add(overlay);overlay.visible=false;
    const loader=new THREE.TextureLoader();const base=process.env.NEXT_PUBLIC_BASE_PATH??'';let surfaceRank=-1;const textureGuard=createGlobeTextureLoadGuard();let highReliefIdle=null,highReliefTimer=null,ultraReliefTimer=null;
    const applySurface=(raw,rank)=>textureGuard.accept(raw,()=>{if(rank<surfaceRank){raw.dispose();return}surfaceRank=rank;raw.colorSpace=THREE.SRGBColorSpace;raw.minFilter=THREE.LinearMipmapLinearFilter;raw.magFilter=THREE.LinearFilter;raw.generateMipmaps=true;raw.anisotropy=Math.min(16,renderer.capabilities.getMaxAnisotropy());const old=baseMaterial.map;baseMaterial.map=raw;baseMaterial.color.setHex(0xffffff);baseMaterial.needsUpdate=true;if(old&&old!==raw)old.dispose();renderRef.current()});
    loader.load(`${base}/data/territory/terrain/earth_relief_4096.webp`,t=>applySurface(t,0),undefined,()=>{});
    const maxGpu=renderer.capabilities.maxTextureSize||4096;
    if(!compact&&maxGpu>=8192)loader.load(`${base}/data/territory/terrain/earth_relief_8192.webp`,t=>applySurface(t,1),undefined,()=>{});
    const loadHighRelief=()=>{if(!textureGuard.isActive())return;if(!compact&&maxGpu>=12288)loader.load(`${base}/data/territory/terrain/earth_relief_12288.webp`,t=>applySurface(t,2),undefined,()=>{});if(!compact&&maxGpu>=16380)ultraReliefTimer=window.setTimeout(()=>{if(textureGuard.isActive())loader.load(`${base}/data/territory/terrain/earth_relief_16380.webp`,t=>applySurface(t,3),undefined,()=>{})},850)};
    if(typeof window.requestIdleCallback==='function')highReliefIdle=window.requestIdleCallback(loadHighRelief,{timeout:900});else highReliefTimer=window.setTimeout(loadHighRelief,260);
    scene.add(new THREE.HemisphereLight(0xf2eee4,0x495653,1.12));scene.add(new THREE.AmbientLight(0xa8aaa3,.26));const sun=new THREE.DirectionalLight(0xffefd6,1.62);sun.position.set(-4.8,2.8,3.5);scene.add(sun);const fill=new THREE.DirectionalLight(0x9eb3b1,.58);fill.position.set(4,-1,-3);scene.add(fill);
    const borderGroup=new THREE.Group(),riverGroup=new THREE.Group(),countryGroup=new THREE.Group(),cityGroup=new THREE.Group();cityGroup.visible=false;scene.add(borderGroup,riverGroup,countryGroup,cityGroup);borderRef.current=borderGroup;riverRef.current=riverGroup;countryLabelsRef.current=countryGroup;cityLabelsRef.current=cityGroup;
    const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=false;controls.enablePan=false;controls.rotateSpeed=.68;controls.zoomSpeed=.72;controls.minDistance=1.03;controls.maxDistance=7;const adaptiveControlSpeed=d=>{const close=clamp((d-1.03)/.72,0,1);controls.rotateSpeed=.12+.56*close;controls.zoomSpeed=.18+.54*close};adaptiveControlSpeed(camera.position.length());
    const runtime={scene,camera,renderer,labels,geometry,baseMaterial,overlay,overlayGeometry,overlayMaterial,controls,resize:null,ro:null,suppressZoom:false,lastDistance:camera.position.length()};
    const updateDynamic=()=>{const d=camera.position.length();const countryMin=d>2.2?.018:d>1.72?.006:d>1.38?.0018:.0002;for(const obj of countryGroup.children){const show=labelVisibleFromCamera(obj.position,camera.position,1.007)&&obj.userData.area>=countryMin;obj.visible=show}const cityGate=zoomIntentRef.current&&d<=CAPITAL_DISTANCE;cityGroup.visible=cityGate;for(const obj of cityGroup.children){if(!cityGate){obj.visible=false;continue}const p=obj.userData.place;const front=labelVisibleFromCamera(obj.position,camera.position,1.009);const nearEnough=p.kind==='capital'?d<=CAPITAL_DISTANCE:d<=CITY_DISTANCE;obj.visible=front&&nearEnough}for(const line of riverGroup.children){const tier=line.userData.tier;line.visible=tier===0||(tier===1&&d<2.05)||(tier===2&&d<1.42)}};
    let renderCount=0;const render=()=>{updateDynamic();renderer.render(scene,camera);labels.render(scene,camera);renderer.domElement.dataset.territoryRenderCount=String(++renderCount)};renderRef.current=render;const onChange=()=>{const d=camera.position.length();adaptiveControlSpeed(d);if(!runtime.suppressZoom&&d<1.2&&d<runtime.lastDistance-.0025)zoomIntentRef.current=true;if(d>CAPITAL_DISTANCE+.08)zoomIntentRef.current=false;runtime.lastDistance=d;render()};controls.addEventListener('change',onChange);
    const resize=()=>{const r=host.getBoundingClientRect(),w=Math.max(1,r.width),h=Math.max(1,r.height);renderer.setSize(w,h,false);labels.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();borderGroup.children.forEach(x=>x.material?.resolution?.set?.(w,h));riverGroup.children.forEach(x=>x.material?.resolution?.set?.(w,h));render()};runtime.resize=resize;resize();const ro=new ResizeObserver(resize);runtime.ro=ro;ro.observe(host);sceneRef.current=runtime;const stopVisibilityObserver=observeMountedGlobeVisibility(runtime,host,()=>sceneRef.current,MutationObserver,element=>getComputedStyle(element).visibility);render();
    return()=>{textureGuard.stop();if(highReliefIdle!==null)window.cancelIdleCallback?.(highReliefIdle);if(highReliefTimer!==null)window.clearTimeout(highReliefTimer);if(ultraReliefTimer!==null)window.clearTimeout(ultraReliefTimer);ro.disconnect();stopVisibilityObserver();controls.removeEventListener('change',onChange);controls.dispose();[borderGroup,riverGroup].forEach(g=>g.traverse(o=>{o.geometry?.dispose?.();o.material?.dispose?.()}));[countryGroup,cityGroup].forEach(g=>g.children.forEach(o=>o.element?.remove?.()));geometry.dispose();overlayGeometry.dispose();baseMaterial.map?.dispose?.();baseMaterial.normalMap?.dispose?.();baseMaterial.dispose();overlayMaterial.dispose();renderer.dispose();renderer.domElement.remove();labels.domElement.remove();sceneRef.current=null};
  },[]);

  // The globe stays mounted while the planar view is active. ResizeObserver
  // does not fire for visibility-only changes. Restore the WebGL viewport and
  // draw synchronously after React has committed the visible globe host, before
  // paint. A deferred requestAnimationFrame can be throttled during projection
  // transitions, leaving an attached canvas showing an old/blank frame.
  useLayoutEffect(()=>{
    if(projection!=='globe')return;
    const runtime=sceneRef.current;
    if(!runtime?.renderer.domElement.isConnected)return;
    const canvas=runtime.renderer.domElement;
    canvas.dataset.territoryProjectionCommitCount=String(
      Number(canvas.dataset.territoryProjectionCommitCount||0)+1
    );
    runtime.resize?.();
    // Visibility and the WebGL backing store can settle in separate tasks,
    // especially after a costly 2D canvas render. Draw immediately, then
    // once in the next task and once after layout has had time to settle.
    // Both retries are scoped to this renderer and canceled on projection
    // change/unmount, so a stale timer cannot revive a hidden/disposed globe.
    const cancelNextTask = scheduleMountedGlobeResize(
      runtime,()=>sceneRef.current,
      callback=>window.setTimeout(callback,0),
      timer=>window.clearTimeout(timer)
    );
    const cancelSettledLayout = scheduleMountedGlobeResize(
      runtime,()=>sceneRef.current,
      callback=>window.setTimeout(callback,160),
      timer=>window.clearTimeout(timer)
    );
    return () => {
      cancelNextTask();
      cancelSettledLayout();
    };
  },[projection]);

  useEffect(()=>{const group=riverRef.current;if(!group||!rivers)return;group.traverse(o=>{o.geometry?.dispose?.();o.material?.dispose?.()});group.clear();const buckets=buildRiverBuckets(rivers);if(buckets[0].length){const major=makeWideLines(buckets[0],RIVER_COLORS[0],mobile?1.55:2.05,.91,'river',0);major.line.renderOrder=5;group.add(major.line)}if(buckets[1].length){const mid=makeThinLines(buckets[1],RIVER_COLORS[1],.8,1);mid.line.renderOrder=5;group.add(mid.line)}if(buckets[2].length){const minor=makeThinLines(buckets[2],RIVER_COLORS[2],.57,2);minor.line.renderOrder=5;group.add(minor.line)}const box=hostRef.current?.getBoundingClientRect();if(box)group.children.forEach(x=>x.material?.resolution?.set?.(box.width,box.height));renderRef.current()},[rivers,mobile]);
  useEffect(()=>{const group=borderRef.current;if(!group)return;group.traverse(o=>{o.geometry?.dispose?.();o.material?.dispose?.()});group.clear();const worldBorderFeatures=(world?.features??[]).filter(f=>!isRussianWorldFeature(f,year,month));const all=buildPolygonSegments(worldBorderFeatures,1.00012,russiaFeatures);if(all.length){const built=makeWideLines(all,0xd2cfbf,mobile?1.25:1.75,.8,'world-border');built.line.renderOrder=6;group.add(built.line)}const ru=buildPolygonSegments(russiaFeatures,1.00014),verified=historyState?.status==='geometry-verified',proxy=historyState?.forwardProxy===true,confidence=String(historyState?.confidence??'').toLowerCase();if(ru.length){if(!verified){const low=proxy||confidence==='low',halo=makeWideLines(ru,0xe1c374,mobile?(low?5.8:4.7):(low?8.2:6.6),proxy?.10:low?.14:.18,'russia-uncertainty');halo.line.renderOrder=6.5;group.add(halo.line)}const built=makeWideLines(ru,verified?0xe1c374:0xd6c58f,verified?(mobile?1.95:2.6):(mobile?1.6:2.1),verified?.95:proxy?.52:.68,'russia-border');built.line.renderOrder=7;group.add(built.line)}for(const item of verifiedBoundaries){const positions=buildVerifiedBoundarySegments(item.data,1.00062);if(!positions.length)continue;const maritime=item.entry.track==='maritime-jurisdiction',datumApprox=item.entry.displayDatumStatus==='source-geographic-untransformed';const underKind=maritime?(datumApprox?'verified-maritime-datum-underlay':'verified-maritime-underlay'):(datumApprox?'verified-boundary-datum-underlay':'verified-boundary-underlay');const lineKind=maritime?(datumApprox?'verified-maritime-datum':'verified-maritime'):(datumApprox?'verified-boundary-datum':'verified-boundary');const under=makeWideLines(positions,maritime?0x102026:0x1b1710,maritime?(mobile?(datumApprox?3.2:2.7):(datumApprox?4.2:3.6)):(mobile?(datumApprox?4.5:3.8):(datumApprox?6.0:5.1)),datumApprox?(maritime?.30:.42):(maritime?.48:.72),underKind);under.line.renderOrder=maritime?7.55:7.7;group.add(under.line);const built=makeWideLines(positions,maritime?0xa9c7c5:0xf3d889,maritime?(mobile?1.35:1.75):(mobile?2.1:2.8),datumApprox?(maritime?.72:.78):(maritime?.88:1),lineKind);built.line.renderOrder=maritime?7.65:8;group.add(built.line)}const box=hostRef.current?.getBoundingClientRect();if(box)group.children.forEach(x=>x.material?.resolution?.set?.(box.width,box.height));renderRef.current()},[world,russiaKey,mobile,historyState?.status,historyState?.confidence,historyState?.forwardProxy,verifiedBoundaryKey,year,backgroundPhase]);
  useEffect(()=>{const group=countryLabelsRef.current;if(!group)return;group.children.forEach(o=>o.element?.remove?.());group.clear();if(world){const ranked=world.features.filter(f=>!isRussianWorldFeature(f,year,month)).map(f=>({f,a:geoArea(f)})).filter(x=>Number.isFinite(x.a)&&x.a>0).sort((a,b)=>b.a-a.a).slice(0,mobile?75:130);for(const {f} of ranked){const label=makeCountryLabel(f);if(label)group.add(label)}}renderRef.current()},[world,mobile,backgroundIdentityKey]);
  useEffect(()=>{const group=cityLabelsRef.current;if(!group)return;group.children.forEach(o=>o.element?.remove?.());group.clear();group.visible=false;for(const p of activePlaces)group.add(makeCityLabel(p));for(const obj of group.children)obj.visible=false;zoomIntentRef.current=false;renderRef.current()},[activePlaces]);
  useEffect(()=>{const r=sceneRef.current;if(!r)return;r.overlay.visible=mode==='states';for(const line of borderRef.current?.children??[]){const kind=line.userData.kind;if(kind==='world-border'){line.material.linewidth=mode==='states'?(mobile?1.55:2.05):(mobile?1.25:1.75);line.material.opacity=mode==='states'?.92:.8}else if(kind==='russia-border'){const verified=historyState?.status==='geometry-verified'&&!historyState?.isAlternativeReconstruction&&historyState?.confidence!=='low',proxy=historyState?.forwardProxy===true;line.material.linewidth=verified?(mode==='states'?(mobile?2.3:3.0):(mobile?1.95:2.6)):(mode==='states'?(mobile?1.85:2.35):(mobile?1.6:2.1));line.material.opacity=verified?(mode==='states'?.99:.95):(mode==='states'?(proxy?.52:.78):(proxy?.52:.68))}else if(kind==='russia-uncertainty'){const low=historyState?.forwardProxy===true||String(historyState?.confidence??'').toLowerCase()==='low';line.material.linewidth=mode==='states'?(mobile?(low?6.4:5.2):(low?9.0:7.2)):(mobile?(low?5.8:4.7):(low?8.2:6.6));line.material.opacity=historyState?.forwardProxy===true?.10:low?.14:mode==='states'?.22:.18}else if(kind==='verified-boundary-underlay'){line.material.linewidth=mode==='states'?(mobile?4.2:5.7):(mobile?3.8:5.1);line.material.opacity=.72}else if(kind==='verified-boundary'){line.material.linewidth=mode==='states'?(mobile?2.35:3.1):(mobile?2.1:2.8);line.material.opacity=1}else if(kind==='verified-maritime-underlay'){line.material.linewidth=mode==='states'?(mobile?3.0:4.0):(mobile?2.7:3.6);line.material.opacity=mode==='states'?.56:.48}else if(kind==='verified-maritime'){line.material.linewidth=mode==='states'?(mobile?1.55:2.0):(mobile?1.35:1.75);line.material.opacity=mode==='states'?.94:.88}else if(kind==='verified-boundary-datum-underlay'){line.material.linewidth=mode==='states'?(mobile?4.9:6.6):(mobile?4.5:6.0);line.material.opacity=mode==='states'?.48:.42}else if(kind==='verified-boundary-datum'){line.material.linewidth=mode==='states'?(mobile?2.25:3.0):(mobile?2.1:2.8);line.material.opacity=mode==='states'?.84:.78}else if(kind==='verified-maritime-datum-underlay'){line.material.linewidth=mode==='states'?(mobile?3.5:4.6):(mobile?3.2:4.2);line.material.opacity=mode==='states'?.36:.30}else if(kind==='verified-maritime-datum'){line.material.linewidth=mode==='states'?(mobile?1.55:2.0):(mobile?1.35:1.75);line.material.opacity=mode==='states'?.80:.72}}const cancelDeferredResize=scheduleMountedGlobeResize(r,()=>sceneRef.current,callback=>requestAnimationFrame(callback),frame=>cancelAnimationFrame(frame));renderRef.current();return cancelDeferredResize;},[mode,mobile,historyState?.status,historyState?.confidence,historyState?.forwardProxy,verifiedBoundaryKey]);
  useEffect(()=>{const r=sceneRef.current;if(!r||projection!=='globe'||mode!=='states')return;if(historyLoading||(!world&&!russiaFeatures.length)){stateTextureRef.current?.dispose?.();stateTextureRef.current=null;r.overlayMaterial.map=null;r.overlayMaterial.needsUpdate=true;r.overlay.visible=false;renderRef.current();return}stateTextureRef.current?.dispose?.();r.overlay.visible=true;const provisional=historyState?.status!=='geometry-verified'||historyState?.isAlternativeReconstruction||historyState?.confidence==='low';const tex=buildStateTexture(world,russiaFeatures,mobile?2048:4096,year,month,provisional);stateTextureRef.current=tex;r.overlayMaterial.map=tex;r.overlayMaterial.needsUpdate=true;renderRef.current()},[mode,projection,world,russiaKey,mobile,historyLoading,year,month,backgroundPhase,historyState?.status,historyState?.confidence,historyState?.isAlternativeReconstruction]);

  const focusRussia=useCallback(()=>{if(projection==='flat'){setFlatCamera({zoom:mobile?2.8:2.5,dx:0,dy:0});return}const r=sceneRef.current;if(!r)return;const[lon,lat]=period.focus;zoomIntentRef.current=false;if(cityLabelsRef.current){cityLabelsRef.current.visible=false;for(const obj of cityLabelsRef.current.children)obj.visible=false}r.suppressZoom=true;r.camera.position.copy(latLonVector(lat,lon,mobile?2.85:2.5));r.controls.target.set(0,0,0);r.controls.update();r.lastDistance=r.camera.position.length();r.suppressZoom=false;renderRef.current()},[period.focus,mobile,projection]);
  useEffect(()=>{focusRussia()},[period.polityId,mobile,projection]);
  useEffect(()=>{const h=()=>setFullscreen(Boolean(document.fullscreenElement));document.addEventListener('fullscreenchange',h);return()=>document.removeEventListener('fullscreenchange',h)},[]);
  async function toggleFullscreen(){const el=hostRef.current?.closest(`.${styles.scene}`);if(!el)return;document.fullscreenElement?await document.exitFullscreen():await el.requestFullscreen()}
  function zoom(f){if(projection==='flat'){setFlatCamera(prev=>({...prev,zoom:clamp(prev.zoom/f,1,12)}));return}const r=sceneRef.current;if(!r)return;const before=r.camera.position.length(),v=r.camera.position.clone();v.setLength(clamp(before*f,1.03,7));if(v.length()<1.2&&v.length()<before-.002)zoomIntentRef.current=true;if(v.length()>CAPITAL_DISTANCE+.08)zoomIntentRef.current=false;r.suppressZoom=true;r.camera.position.copy(v);r.controls.update();r.lastDistance=v.length();r.suppressZoom=false;renderRef.current()}
  const scrollToYear=useCallback((next,behavior='smooth')=>{const el=timelineRef.current;if(!el)return;const y=clamp(Math.round(next),TERRITORY_MIN_YEAR,TERRITORY_MAX_YEAR),left=(y-TERRITORY_MIN_YEAR)*YEAR_PX;timelineScrollGateRef.current.begin(left,behavior);el.scrollTo({left,behavior});setYear(y)},[]);
  useEffect(()=>{const frame=requestAnimationFrame(()=>scrollToYear(initialYear,'auto'));return()=>cancelAnimationFrame(frame)},[]);
  function onTimelineScroll(){if(scrollFrame.current)cancelAnimationFrame(scrollFrame.current);scrollFrame.current=requestAnimationFrame(()=>{scrollFrame.current=null;const el=timelineRef.current;if(el&&timelineScrollGateRef.current.shouldUpdateYear(el.scrollLeft)){const next=clamp(Math.round(TERRITORY_MIN_YEAR+el.scrollLeft/YEAR_PX),TERRITORY_MIN_YEAR,TERRITORY_MAX_YEAR);setYear(prev=>prev===next?prev:next)}})}
  // React's delegated wheel listeners are passive in Chromium. Attach a native
  // non-passive listener so year scrubbing does not scroll the enclosing page.
  // Native selectors/buttons keep their own wheel behavior.
  useEffect(()=>{
    const node=timelineHostRef.current;
    if(!node)return;
    const onTimelineWheel=e=>{
      if(!shouldHandleTimelineWheel(e.target))return;
      const el=timelineRef.current;
      if(!el)return;
      const raw=Math.abs(e.deltaY)>=Math.abs(e.deltaX)?e.deltaY:e.deltaX;
      if(!Number.isFinite(raw)||raw===0)return;
      // Cancel default scrolling even while throttling repeat wheel events.
      e.preventDefault();
      const now=performance.now();
      if(now-timelineWheelRef.current<62)return;
      timelineWheelRef.current=now;
      const wasJumping=timelineScrollGateRef.current.isActive();
      timelineScrollGateRef.current.cancel();
      const current=wasJumping?year:clamp(Math.round(TERRITORY_MIN_YEAR+el.scrollLeft/YEAR_PX),TERRITORY_MIN_YEAR,TERRITORY_MAX_YEAR);
      scrollToYear(current+(raw>0?1:-1),'auto');
    };
    node.addEventListener('wheel',onTimelineWheel,{passive:false});
    return()=>node.removeEventListener('wheel',onTimelineWheel);
  },[year,scrollToYear]);
  // Native scrollend also fires if a smooth jump is aborted before reaching its
  // requested offset (for example by browser scroll anchoring). Without this
  // release, later scrollbar movement can be ignored indefinitely.
  function onTimelineScrollEnd(){if(!timelineScrollGateRef.current.isActive())return;timelineScrollGateRef.current.cancel();onTimelineScroll()}
  function cancelTimelineJump(){timelineScrollGateRef.current.cancel()}
  function jump(dir){const list=dir>0?snapshots.filter(y=>y>year):snapshots.filter(y=>y<year).reverse();if(list.length)scrollToYear(list[0])}
  function onEraJump(e){const next=Number(e.target.value);if(Number.isFinite(next))scrollToYear(next)}
  function onMonthChange(e){const next=Number(e.target.value);if(Number.isFinite(next))setMonth(clamp(next,1,12))}

  function commitYearInput(){
    const next=Number(yearDraft);
    if(yearDraft!==null&&/^\d{3,4}$/.test(yearDraft)&&next>=TERRITORY_MIN_YEAR&&next<=TERRITORY_MAX_YEAR)scrollToYear(next,'auto');
    setYearDraft(null);
  }
  const worldContextCaveat = worldHistoricalContextCaveat({year,month}, worldYear);
  const compactWorldContextCaveat = worldHistoricalContextCompactCaveat({year,month}, worldYear);
  const claimDisclosure=modernClaimDisclosure({year,month},historyState);
  return <main className={styles.page} data-territory-view={detailsView?'detail':'minimal'}><section className={styles.scene}>
    <div className={styles.space}/><div ref={hostRef} className={styles.globeHost} style={projection==='flat'?{visibility:'hidden',pointerEvents:'none'}:undefined}/>{projection==='flat'?<HistoricalTerritoryFlatMap world={world} russiaFeatures={russiaFeatures} verifiedBoundaries={verifiedBoundaries} historyState={historyState} historyLoading={historyLoading} worldYear={worldYear} year={year} month={month} focus={period.focus} mode={mode} camera={flatCamera} onCameraChange={setFlatCamera} mobile={mobile}/>:null}
    <header className={styles.topbar}><div className={styles.brand}><span>Р</span><strong>Правители<br/>России</strong></div><div className={styles.topActions}><button className={mode==='relief'?styles.active:''} onClick={()=>setMode('relief')}>Рельеф</button><button className={mode==='states'?styles.active:''} onClick={()=>setMode('states')}>Государства</button><button onClick={toggleFullscreen}>{fullscreen?'Свернуть':'На весь экран'}</button></div></header>
    <aside id="territory-history-details" className={styles.story} data-history-loaded-month={historyState?.month??''} aria-busy={historyLoading}><small>{period.era}</small><div><h1>{period.label}</h1><b>{MONTH_LABELS[month-1]} {year}</b></div><p>Исторический мировой срез {worldYear??'—'} года · {historyState?`History Core ${historyState.month} · ${historyState.status==='geometry-verified'?'геометрия прошла внутренний аудит; независимая точность не подтверждена':`реконструкция · достоверность ${historyState.confidence??'не указана'}${historyState.forwardProxy?' · контур перенесён из более позднего периода':''}${historyState.expiredProxy?' · контур использован после окончания периода источника':''}`}`:historyLoading?'History Core: загрузка геометрии':'History Core: геометрия недоступна — граница России скрыта'}{verifiedStateBoundaryCount?` · границ с внутренней проверкой: ${verifiedStateBoundaryCount}`:''}{verifiedMaritimeCount?` · морское разграничение: ${verifiedMaritimeCount}`:''}{verifiedDatumWarningCount?` · исходная СК: ${verifiedDatumWarningCount}`:''} · рельеф, границы, названия и гидрография</p><p className={styles.evidenceStatus} role="status">{historyLoading?'Загрузка исторического контура…':!historyState?'Контур недоступен — граница скрыта':historyState.status==='geometry-verified'?'Контур: внутренняя геометрическая проверка · независимая точность не подтверждена':`Контур: предварительная реконструкция · уверенность ${historyState.confidence??'не указана'}${historyState.forwardProxy?' · использован более поздний контур':''}${historyState.expiredProxy?' · источник вне срока действия':''}`}</p>{webglUnavailable&&<p className={styles.evidenceStatus} role="status">WebGL недоступен. Открыта плоская карта.</p>}{claimDisclosure&&<details className={styles.sourceCredit} data-territory-claim-disclosure><summary>{claimDisclosure.shortText}</summary><p>{claimDisclosure.text}</p><ul>{claimDisclosure.sources.map(source=><li key={source.label}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.label}</a></li>)}</ul></details>}{historyState?.sourceWarning&&<p className={styles.evidenceStatus} role="note">{historyState.sourceWarning}</p>}{Array.isArray(historyState?.sourceIntervals)&&historyState.sourceIntervals.length>0?<div className={styles.sourceCredit}>Датировка показанного контура: {historyState.sourceIntervals.slice(0,4).map((interval,index)=><span key={index}>{index>0?' · ':''}{interval.start??'начало неизвестно'} — {interval.end??'конец неизвестен'}</span>)}{historyState.sourceIntervals.length>4?<details><summary>Показать остальные датировки ({historyState.sourceIntervals.length-4})</summary><ul>{historyState.sourceIntervals.slice(4).map((interval,index)=><li key={index}>{interval.start??'начало неизвестно'} — {interval.end??'конец неизвестен'}</li>)}</ul></details>:null}. {historyState.forwardProxy?'Используется до начала датировки источника.':historyState.expiredProxy?'Используется после окончания датировки источника.':'Датировка исходной геометрии, не подтверждение точности границы.'}</div>:null}{historyState?.sourceUrl?<p className={styles.sourceCredit}>Контур: <a href={historyState.sourceUrl} target="_blank" rel="noopener noreferrer">{historyState.sourceAttribution??'исторический источник'}</a> · {historyState.sourceCertainty==='schematic'?'схематично':historyState.sourceCertainty==='documented'?'источник классифицирует как документированное':historyState.sourceCertainty==='approximate'?'приблизительно':'точность неизвестна'} · {`${historyState.sourceLicense??'лицензия источника не указана'} · ${mobile?'не проверено независимо':'независимая точность не подтверждена'}`}</p>:null}{Array.isArray((historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])))&& (historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).length>0?<details className={styles.sourceCredit}><summary>Исторические документы и происхождение реконструкции ({(historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).length})</summary><p>Документы подтверждают исторический контекст, но не точность нарисованных границ.</p><ul>{(historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).slice(0,12).map((document,index)=><li key={document.id??index}>{document.url?<a href={document.url} target="_blank" rel="noopener noreferrer">{document.title??document.id}</a>:<span>{document.title??document.id}</span>}{document.tier?` · ${document.tier}`:''}</li>)}</ul>{(historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).length>12?<details><summary>Показать остальные документы ({(historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).length-12})</summary><ul>{(historyState?.isAlternativeReconstruction&&Array.isArray(historyState.displayEvidenceDocuments)&&historyState.displayEvidenceDocuments.length?historyState.displayEvidenceDocuments:(historyState?.evidenceDocuments??[])).slice(12).map((document,index)=><li key={document.id??`extra-${index}`}>{document.url?<a href={document.url} target="_blank" rel="noopener noreferrer">{document.title??document.id}</a>:<span>{document.title??document.id}</span>}{document.tier?` · ${document.tier}`:''}</li>)}</ul></details>:null}</details>:null}{worldContextCaveat?<div role="note" className={styles.worldContextWarning}><span className={styles.worldContextLong}>{worldContextCaveat}</span><details className={styles.worldContextCompact}><summary>{compactWorldContextCaveat}</summary><div>{worldContextCaveat}</div></details></div>:null}</aside>
    <div className={styles.zoomTools}><button type="button" aria-label="Приблизить карту" title="Приблизить" onClick={()=>zoom(.78)}>+</button><button type="button" aria-label="Отдалить карту" title="Отдалить" onClick={()=>zoom(1.28)}>−</button><button type="button" aria-label="Вернуть карту к России" title="Показать Россию" onClick={focusRussia}>◎</button>{!webglUnavailable&&<button className={styles.projectionToggle} onClick={()=>setProjection(prev=>prev==='globe'?'flat':'globe')} aria-label={projection==='globe'?'Показать плоскую карту':'Показать глобус'} title={projection==='globe'?'Плоская карта':'Глобус'}>{projection==='globe'?'2D':'3D'}</button>}</div>
    <section ref={timelineHostRef} className={styles.timeline}><div className={styles.timelineHead}><input className={styles.mobileYear} data-territory-year-input type="text" inputMode="numeric" pattern="[0-9]{3,4}" maxLength={4} aria-label="Выбрать исторический год" aria-describedby="territory-history-details" value={yearDraft??String(year)} onFocus={e=>{setYearDraft(String(year));e.target.select()}} onChange={e=>setYearDraft(e.target.value.replace(/\D/g,''))} onBlur={commitYearInput} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}else if(e.key==='Escape'){setYearDraft(null);e.currentTarget.blur()}}}/><button className={styles.timelinePrev} aria-label="Предыдущий год" title="Предыдущий год" onClick={()=>jump(-1)}>‹</button><div className={styles.timelineTitle}><strong>{period.shortLabel}</strong><span>Листайте шкалу или используйте стрелки · месяц справа</span></div><label className={styles.eraJump}><span>Эпоха</span><select aria-label="Быстрый переход к эпохе" value={eraOptions.reduce((best,x)=>x.year<=year?x.year:best,eraOptions[0]?.year??TERRITORY_MIN_YEAR)} onChange={onEraJump}>{eraOptions.map(x=><option key={x.year} value={x.year}>{x.label} · {x.year}</option>)}</select></label><label className={styles.timelineDate}><b className={styles.timelineYear}>{year}</b><select aria-label="Месяц" value={month} onChange={onMonthChange}>{MONTH_LABELS.map((label,index)=><option key={label} value={index+1}>{label}</option>)}</select></label><button className={styles.timelineNext} aria-label="Следующий год" title="Следующий год" onClick={()=>jump(1)}>›</button></div><div className={styles.rulerWrap}><div className={styles.centerNeedle}/><div ref={timelineRef} className={styles.rulerViewport} tabIndex={0} role="region" aria-label="Шкала исторических лет, прокручивается горизонтально" onScroll={onTimelineScroll} onScrollEnd={onTimelineScrollEnd} onPointerDown={cancelTimelineJump} onTouchStart={cancelTimelineJump} onKeyDown={cancelTimelineJump}><div className={styles.ruler} style={{width:`calc(100% + ${TIMELINE_SPAN_PX}px)`}}>{ticks.map(y=><i key={y} className={`${styles.tick} ${y%50===0?styles.majorTick:''}`} style={{left:`calc(50% - ${TIMELINE_SPAN_PX/2}px + ${(y-TERRITORY_MIN_YEAR)*YEAR_PX}px)`}}>{y%50===0?<span>{y}</span>:null}</i>)}{POLITY_TRANSITION_YEARS.map(y=><i key={`e-${y}`} className={styles.eventTick} style={{left:`calc(50% - ${TIMELINE_SPAN_PX/2}px + ${(y-TERRITORY_MIN_YEAR)*YEAR_PX}px)`}}/>)}</div></div></div></section>
  </section></main>;
}
