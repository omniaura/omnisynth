/**
 * Primordial-safe, self-contained Worklet (`Worklet.prototype.addModule` /
 * `AudioWorklet.prototype.addModule`) isolation guard shared by
 * `shared/frame-sandbox.ts` (desktop Strudel/Hydra frames and CLI render page)
 * and `cli/browser.ts` (Playwright/Electron `initScript`).
 *
 * Both `createWorkletModuleAnalyzer` and `installWorkletAddModuleGuard` are
 * intentionally closure-free so `cli/browser.ts` can serialize them directly
 * into the host `initScript` without duplicating any guard logic.
 *
 * Security invariants:
 * - Single-fetch, zero-TOCTOU execution: every module in the transitive static
 *   ES module graph is fetched ONCE with `redirect: "error"` and the caller's
 *   validated `WorkletOptions.credentials`, bounded by aggregate byte and module
 *   limits, rewritten to link validated dependency `blob:` URLs and preserve
 *   exact `import.meta.url` values, and executed from those exact validated bytes.
 * - Lockdown prelude (`WORKLET_LOCKDOWN_PRELUDE` + CLI seeded PRNG) is imported
 *   as dependency #0 of a two-import shim so `WebAssembly` and `SharedArrayBuffer`
 *   are disabled before any user module or hoisted static dependency evaluates.
 */

export const MAX_WORKLET_MODULE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKLET_MODULES = 256;
export const MAX_CONCURRENT_WORKLET_LOADS = 16;

/**
 * Prelude imported as the first static ES module dependency of every Worklet
 * (`AudioWorkletGlobalScope`) so untrusted worklet code — including hoisted
 * static `import` graphs — cannot regain `WebAssembly` or `SharedArrayBuffer`.
 */
export const WORKLET_LOCKDOWN_PRELUDE =
  '(()=>{const a=Reflect.apply,c=Reflect.construct,d=Object.defineProperty,g=Object.getOwnPropertyDescriptor,p=Object.getPrototypeOf,x=Object.preventExtensions,o=Object.hasOwn,oc=Object.create,ok=Object.keys,isArr=Array.isArray,mCeil=Math.ceil,T=TypeError,R=RangeError,W=WeakSet,wa=W.prototype.add,wh=W.prototype.has,M=WeakMap,mg=M.prototype.get,ms=M.prototype.set,OrigMap=typeof Map==="function"?Map:null,mGet=OrigMap?OrigMap.prototype.get:null,mSet=OrigMap?OrigMap.prototype.set:null,mHas=OrigMap?OrigMap.prototype.has:null,OrigSet=typeof Set==="function"?Set:null,sAdd=OrigSet?OrigSet.prototype.add:null,P=Proxy,symIter=typeof Symbol==="function"?Symbol.iterator:null,symTag=typeof Symbol==="function"?Symbol.toStringTag:null;for(const k of ["WebAssembly","SharedArrayBuffer"]){try{d(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}if(typeof registerProcessor==="function"&&!globalThis.__omnisynthDjfHooked){try{d(globalThis,"__omnisynthDjfHooked",{value:true,writable:false,configurable:false,enumerable:false});const origReg=registerProcessor;const OrigAWP=typeof AudioWorkletProcessor==="function"?AudioWorkletProcessor:null;const awpProto=OrigAWP&&OrigAWP.prototype;const portGet=awpProto&&g(awpProto,"port")?.get;const mpProto=typeof MessagePort==="function"?MessagePort.prototype:null;const etProto=typeof EventTarget==="function"?EventTarget.prototype:null;const meProto=typeof MessageEvent==="function"?MessageEvent.prototype:null;const evProto=typeof Event==="function"?Event.prototype:null;const addEL=etProto&&g(etProto,"addEventListener")?.value;const portStart=mpProto&&g(mpProto,"start")?.value;const portClose=mpProto&&g(mpProto,"close")?.value;const portPost=mpProto&&g(mpProto,"postMessage")?.value;const mpOnMsgGet=mpProto&&g(mpProto,"onmessage")?.get;try{const gPort=globalThis.port;if(gPort&&typeof gPort==="object"&&typeof portClose==="function")a(portClose,gPort,[]);}catch{}for(let gpCur=globalThis,gi=0;gi<6&&gpCur&&gpCur!==Object.prototype;gi++){const gpd=g(gpCur,"port");if(gpd&&gpd.configurable!==false){try{d(gpCur,"port",{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}try{gpCur=p(gpCur);}catch{break;}}try{d(globalThis,"port",{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}const evDataGet=meProto&&g(meProto,"data")?.get;const evPortsGet=meProto&&g(meProto,"ports")?.get;const stopImm=evProto&&g(evProto,"stopImmediatePropagation")?.value;const origSC=typeof structuredClone==="function"?structuredClone:null;const abLenGet=typeof ArrayBuffer==="function"?g(ArrayBuffer.prototype,"byteLength")?.get:null;const abMaxLenGet=typeof ArrayBuffer==="function"?g(ArrayBuffer.prototype,"maxByteLength")?.get:null;const OrigU8=typeof Uint8Array==="function"?Uint8Array:null;const u8Set=OrigU8?OrigU8.prototype.set:null;const taProto=OrigU8?p(OrigU8.prototype):null;const taLenGet=taProto&&g(taProto,"byteLength")?.get;const taOffGet=taProto&&g(taProto,"byteOffset")?.get;const taCountGet=taProto&&g(taProto,"length")?.get;const taBufGet=taProto&&g(taProto,"buffer")?.get;const taTagGet=taProto&&symTag?g(taProto,symTag)?.get:null;const taCtors=oc(null);for(const tn of ["Int8Array","Uint8Array","Uint8ClampedArray","Int16Array","Uint16Array","Int32Array","Uint32Array","Float16Array","Float32Array","Float64Array","BigInt64Array","BigUint64Array"]){if(typeof globalThis[tn]==="function")taCtors[tn]=globalThis[tn];}const OrigDV=typeof DataView==="function"?DataView:null;const dvLenGet=OrigDV&&g(OrigDV.prototype,"byteLength")?.get;const dvOffGet=OrigDV&&g(OrigDV.prototype,"byteOffset")?.get;const dvBufGet=OrigDV&&g(OrigDV.prototype,"buffer")?.get;const blobSizeGet=typeof Blob==="function"?g(Blob.prototype,"size")?.get:null;const blobTypeGet=typeof Blob==="function"?g(Blob.prototype,"type")?.get:null;const fileNameGet=typeof File==="function"?g(File.prototype,"name")?.get:null;const OrigDate=typeof Date==="function"?Date:null;const dateTime=OrigDate?OrigDate.prototype.getTime:null;const OrigRE=typeof RegExp==="function"?RegExp:null;const reSrcGet=OrigRE&&g(OrigRE.prototype,"source")?.get;const reFlagsGet=OrigRE&&g(OrigRE.prototype,"flags")?.get;const OrigStr=String,strValOf=String.prototype.valueOf,OrigNum=Number,numValOf=Number.prototype.valueOf,OrigBool=Boolean,boolValOf=Boolean.prototype.valueOf,OrigObj=Object;const biValOf=typeof BigInt==="function"?BigInt.prototype.valueOf:null;const biToStr=typeof BigInt==="function"?BigInt.prototype.toString:null;const biZero=typeof BigInt==="function"?BigInt(0):null;const biMax=typeof BigInt==="function"?(BigInt(1)<<BigInt(65536)):null;const mapEntries=OrigMap?OrigMap.prototype.entries:null;const mapIterNext=mapEntries?p(a(mapEntries,new OrigMap(),[])).next:null;const setValues=OrigSet?OrigSet.prototype.values:null;const setIterNext=setValues?p(a(setValues,new OrigSet(),[])).next:null;const OrigErr=Error,errProto=Error.prototype,errIsErr=typeof Error.isError==="function"?Error.isError:null,objToStr=Object.prototype.toString;const errProps=["name","message","stack","cause","errors"];const OrigQee=typeof QuotaExceededError==="function"?QuotaExceededError:null;const qeeProto=OrigQee?OrigQee.prototype:null;const qeeSuper=qeeProto?p(qeeProto):null;const domExProto=(typeof DOMException==="function"?DOMException.prototype:null)||(qeeSuper&&qeeSuper!==errProto&&qeeSuper!==Object.prototype?qeeSuper:null);const OrigDomEx=typeof DOMException==="function"?DOMException:(domExProto&&typeof domExProto.constructor==="function"?domExProto.constructor:null);const domExNameGet=domExProto?g(domExProto,"name")?.get:null;const domExMsgGet=domExProto?g(domExProto,"message")?.get:null;try{d(OrigErr,"prepareStackTrace",{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}for(const ep of [errProto,domExProto,qeeProto]){if(!ep)continue;for(const ek of ["name","message","quota","requested"]){const ed=g(ep,ek);if(ed&&ed.configurable!==false){try{if("value" in ed)d(ep,ek,{value:ed.value,writable:!!ed.writable,configurable:false,enumerable:!!ed.enumerable});else d(ep,ek,{get:ed.get,set:ed.set,configurable:false,enumerable:!!ed.enumerable});}catch{}}}try{x(ep);}catch{}}const isProtoOf=Object.prototype.isPrototypeOf;const rsLockedGet=typeof ReadableStream==="function"?g(ReadableStream.prototype,"locked")?.get:null;const wsLockedGet=typeof WritableStream==="function"?g(WritableStream.prototype,"locked")?.get:null;const tsReadGet=typeof TransformStream==="function"?g(TransformStream.prototype,"readable")?.get:null;const mpOnMsgBranded=typeof mpOnMsgGet==="function"&&(()=>{try{a(mpOnMsgGet,{},[]);return false;}catch{return true;}})();const stopped=new W(),attached=new W(),claimed=new W(),portOwner=new M(),postCounts=new M();const isMP=(v)=>{if(!v||typeof v!=="object")return false;if(a(mg,portOwner,[v]))return true;if(mpOnMsgBranded){try{a(mpOnMsgGet,v,[]);return true;}catch{}}else if(mpProto){try{if(a(isProtoOf,mpProto,[v]))return true;}catch{}}return false;};const isStream=(v)=>{if(!v||typeof v!=="object")return false;if(typeof rsLockedGet==="function"){try{a(rsLockedGet,v,[]);return true;}catch{}}if(typeof wsLockedGet==="function"){try{a(wsLockedGet,v,[]);return true;}catch{}}if(typeof tsReadGet==="function"){try{a(tsReadGet,v,[]);return true;}catch{}}return false;};const isAB=(v)=>{if(!v||typeof v!=="object"||typeof abLenGet!=="function")return false;try{a(abLenGet,v,[]);return true;}catch{return false;}};const abCapBytes=(ab)=>{let b=a(abLenGet,ab,[])||0;if(typeof abMaxLenGet==="function"){try{const mb=a(abMaxLenGet,ab,[])||0;if(mb>b)b=mb;}catch{}}return b;};const bufBytes=(v)=>{if(!v||typeof v!=="object")return 0;if(typeof abLenGet==="function"){try{return abCapBytes(v);}catch{}}if(typeof taLenGet==="function"){try{let b=a(taLenGet,v,[])||0;if(typeof taBufGet==="function"&&typeof abLenGet==="function"){const ab=a(taBufGet,v,[]);const abl=ab?abCapBytes(ab):0;if(abl>b)b=abl;}return b;}catch{}}if(typeof dvLenGet==="function"){try{let b=a(dvLenGet,v,[])||0;if(typeof dvBufGet==="function"&&typeof abLenGet==="function"){const ab=a(dvBufGet,v,[]);const abl=ab?abCapBytes(ab):0;if(abl>b)b=abl;}return b;}catch{}}if(typeof blobSizeGet==="function"){try{return a(blobSizeGet,v,[])||0;}catch{}}return 0;};const sealTransferList=(items,len)=>{const out=[];for(let i=0;i<len;i++){d(out,i,{value:items[i],writable:false,configurable:false,enumerable:true});}if(symIter){d(out,symIter,{value:()=>{let i=0;const iter=oc(null);iter.next=()=>{const res=oc(null);if(i<len){res.value=items[i++];res.done=false;}else{res.value=undefined;res.done=true;}return res;};return iter;},writable:false,configurable:false,enumerable:false});}try{x(out);}catch{}return out;};const sanitizeParamDescs=(ctor)=>{const raw=ctor.parameterDescriptors;if(raw===undefined||raw===null)return sealTransferList(oc(null),0);if(typeof raw!=="object"&&typeof raw!=="function")throw new T("AudioWorkletProcessor parameterDescriptors must be iterable.");const iterFn=symIter?raw[symIter]:undefined;if(typeof iterFn!=="function")throw new T("AudioWorkletProcessor parameterDescriptors must be iterable.");const it=a(iterFn,raw,[]);const items=oc(null);const seen=oc(null);let len=0;for(;;){const step=it.next();if(step.done)break;if(len>=64){try{if(typeof it.return==="function")it.return();}catch{}throw new R("AudioWorkletProcessor parameterDescriptors exceeds maximum 64 entries.");}const item=step.value;if(!item||(typeof item!=="object"&&typeof item!=="function"))throw new T("AudioParamDescriptor must be an object.");const rawName=item.name;if(rawName===undefined)throw new T("AudioParamDescriptor requires a name.");const pName=OrigStr(rawName);if(!pName||pName.length>128)throw new R("AudioParamDescriptor name must be 1..128 characters.");if(seen[pName])throw new T("Duplicate AudioParamDescriptor name.");seen[pName]=true;const clean={};d(clean,"name",{value:pName,writable:false,configurable:false,enumerable:true});const dv=item.defaultValue;if(dv!==undefined)d(clean,"defaultValue",{value:OrigNum(dv),writable:false,configurable:false,enumerable:true});const minV=item.minValue;if(minV!==undefined)d(clean,"minValue",{value:OrigNum(minV),writable:false,configurable:false,enumerable:true});const maxV=item.maxValue;if(maxV!==undefined)d(clean,"maxValue",{value:OrigNum(maxV),writable:false,configurable:false,enumerable:true});const ar=item.automationRate;if(ar!==undefined){const arStr=OrigStr(ar);if(arStr!=="a-rate"&&arStr!=="k-rate")throw new T("Invalid AudioParamDescriptor automationRate.");d(clean,"automationRate",{value:arStr,writable:false,configurable:false,enumerable:true});}try{x(clean);}catch{}items[len++]=clean;}return sealTransferList(items,len);};const snapshotMsg=(root,limit,trList)=>{let total=0,nodes=0,outTrLen=0;const memo=OrigMap?new OrigMap():null;const trSet=trList?new W():null;const outTr=oc(null);const outTrSeen=new W();if(trList&&trSet){for(let i=0;i<trList.length;i++)a(wa,trSet,[trList[i]]);}const fail=()=>{throw new R("AudioWorkletProcessor port.postMessage() payload exceeds limit.");};const addBytes=(n)=>{if(n>0)total+=n;if(total>limit)fail();};const addBI=(bi)=>{if(biZero===null||!biMax||!biToStr)fail();const abs=bi<biZero?-bi:bi;if(abs>=biMax)fail();try{addBytes(mCeil(a(biToStr,abs,[16]).length/2));}catch{fail();}};const copyAB=(ab)=>{if(memo&&a(mHas,memo,[ab]))return a(mGet,memo,[ab]);const len=a(abLenGet,ab,[])||0;addBytes(abCapBytes(ab));if(!OrigU8||!u8Set||typeof taBufGet!=="function")fail();const u8=new OrigU8(len);if(len>0)a(u8Set,u8,[new OrigU8(ab)]);const copy=a(taBufGet,u8,[]);if(memo)a(mSet,memo,[ab,copy]);if(trSet&&a(wh,trSet,[ab])&&!a(wh,outTrSeen,[copy])){a(wa,outTrSeen,[copy]);outTr[outTrLen++]=copy;}return copy;};const snap=(v,depth)=>{if(v===null||v===undefined||typeof v==="boolean"||typeof v==="number")return v;if(++nodes>64||depth>4)fail();if(typeof v==="string"){addBytes(v.length*2);return v;}if(typeof v==="bigint"){addBI(v);return v;}if(typeof v!=="object")throw new T("Uncloneable value in AudioWorkletProcessor port.postMessage().");if(isMP(v))throw new T("Transferring an AudioWorklet MessagePort is disabled.");if(isStream(v))throw new T("Transferring Web Streams from AudioWorklet is disabled.");if(memo&&a(mHas,memo,[v]))return a(mGet,memo,[v]);if(typeof abLenGet==="function"){let okAb=false;try{a(abLenGet,v,[]);okAb=true;}catch{}if(okAb)return copyAB(v);}if(typeof taLenGet==="function"&&typeof taBufGet==="function"&&typeof taOffGet==="function"&&typeof taCountGet==="function"){let okTa=false,off=0,cnt=0,ab=null,tag="";try{a(taLenGet,v,[]);off=a(taOffGet,v,[])||0;cnt=a(taCountGet,v,[])||0;ab=a(taBufGet,v,[]);tag=typeof taTagGet==="function"?a(taTagGet,v,[]):"";okTa=true;}catch{}if(okTa){const cb=copyAB(ab);const Ctor=taCtors[tag]||OrigU8;const out=new Ctor(cb,off,cnt);if(memo)a(mSet,memo,[v,out]);return out;}}if(OrigDV&&typeof dvLenGet==="function"&&typeof dvBufGet==="function"&&typeof dvOffGet==="function"){let okDv=false,len=0,off=0,ab=null;try{len=a(dvLenGet,v,[])||0;off=a(dvOffGet,v,[])||0;ab=a(dvBufGet,v,[]);okDv=true;}catch{}if(okDv){const cb=copyAB(ab);const out=new OrigDV(cb,off,len);if(memo)a(mSet,memo,[v,out]);return out;}}if(typeof blobSizeGet==="function"){let okBl=false,blSz=0;try{blSz=a(blobSizeGet,v,[])||0;okBl=true;}catch{}if(okBl){addBytes(blSz);if(typeof blobTypeGet==="function"){try{const bt=a(blobTypeGet,v,[]);if(typeof bt==="string")addBytes(bt.length*2);}catch{}}if(typeof fileNameGet==="function"){try{const fn=a(fileNameGet,v,[]);if(typeof fn==="string")addBytes(fn.length*2);}catch{}}if(memo)a(mSet,memo,[v,v]);return v;}}if(OrigDate&&dateTime){let okDt=false,tv=0;try{tv=a(dateTime,v,[]);okDt=true;}catch{}if(okDt){const out=new OrigDate(tv);if(memo)a(mSet,memo,[v,out]);return out;}}if(OrigRE&&typeof reSrcGet==="function"){let okRe=false,src="",fl="";try{src=a(reSrcGet,v,[]);fl=typeof reFlagsGet==="function"?a(reFlagsGet,v,[]):"";okRe=true;}catch{}if(okRe){addBytes((src.length+fl.length)*2);const out=new OrigRE(src,fl);if(memo)a(mSet,memo,[v,out]);return out;}}{let okS=false,sv="";try{sv=a(strValOf,v,[]);okS=typeof sv==="string";}catch{}if(okS){addBytes(sv.length*2);const out=new OrigStr(sv);if(memo)a(mSet,memo,[v,out]);return out;}}try{const nv=a(numValOf,v,[]);if(typeof nv==="number"){const out=new OrigNum(nv);if(memo)a(mSet,memo,[v,out]);return out;}}catch{}try{const bv=a(boolValOf,v,[]);if(typeof bv==="boolean"){const out=new OrigBool(bv);if(memo)a(mSet,memo,[v,out]);return out;}}catch{}if(biValOf){let okB=false,bi=biZero;try{bi=a(biValOf,v,[]);okB=typeof bi==="bigint";}catch{}if(okB){addBI(bi);const out=OrigObj(bi);if(memo)a(mSet,memo,[v,out]);return out;}}if(OrigMap&&mapEntries&&mapIterNext&&mSet){let it=null;try{it=a(mapEntries,v,[]);}catch{}if(it){const out=new OrigMap();if(memo)a(mSet,memo,[v,out]);let cnt=0;for(;;){const st=a(mapIterNext,it,[]);if(st.done)break;if(++cnt>64)fail();const sk=snap(st.value[0],depth+1);const sv=snap(st.value[1],depth+1);a(mSet,out,[sk,sv]);}return out;}}if(OrigSet&&setValues&&setIterNext&&sAdd){let it=null;try{it=a(setValues,v,[]);}catch{}if(it){const out=new OrigSet();if(memo)a(mSet,memo,[v,out]);let cnt=0;for(;;){const st=a(setIterNext,it,[]);if(st.done)break;if(++cnt>64)fail();a(sAdd,out,[snap(st.value,depth+1)]);}return out;}}if(typeof domExNameGet==="function"){let okDe=false,dn="",dm="";try{dn=a(domExNameGet,v,[]);dm=typeof domExMsgGet==="function"?a(domExMsgGet,v,[]):"";okDe=true;}catch{}if(okDe){const sn=snap(dn,depth+1),sm=snap(dm,depth+1);const out=OrigDomEx?new OrigDomEx(typeof sm==="string"?sm:"",typeof sn==="string"?sn:"Error"):new OrigErr(typeof sm==="string"?sm:"");if(memo)a(mSet,memo,[v,out]);const sDesc=g(v,"stack");const rawStack=sDesc&&"value" in sDesc?sDesc.value:v.stack;const ss=rawStack!==undefined?snap(rawStack,depth+1):"";d(out,"stack",{value:typeof ss==="string"?ss:"",writable:false,enumerable:false,configurable:false});try{x(out);}catch{}return out;}}let isErr=false;if(errIsErr){try{isErr=errIsErr(v);}catch{}}if(!isErr){try{isErr=a(isProtoOf,errProto,[v]);}catch{}}if(!isErr){try{isErr=a(objToStr,v,[])==="[object Error]";}catch{}}if(isErr){const out=new OrigErr("");if(memo)a(mSet,memo,[v,out]);const readErrProp=(ep)=>{const desc=g(v,ep);if(desc&&"value" in desc)return desc.value;return v[ep];};let hadName=false,hadMsg=false,hadStack=false;for(let ei=0;ei<5;ei++){const ep=errProps[ei];const raw=readErrProp(ep);if(raw!==undefined){const isStrProp=ep==="name"||ep==="message"||ep==="stack";if(isStrProp){const sv=typeof raw==="string"?snap(raw,depth+1):(ep==="name"?"Error":"");d(out,ep,{value:sv,writable:false,enumerable:false,configurable:false});}else{const sv=snap(raw,depth+1);d(out,ep,{value:sv,writable:false,enumerable:false,configurable:false});}if(ep==="name")hadName=true;else if(ep==="message")hadMsg=true;else if(ep==="stack")hadStack=true;}}if(!hadName)d(out,"name",{value:"Error",writable:false,enumerable:false,configurable:false});if(!hadMsg)d(out,"message",{value:"",writable:false,enumerable:false,configurable:false});if(!hadStack)d(out,"stack",{value:"",writable:false,enumerable:false,configurable:false});try{x(out);}catch{}return out;}const arrFlag=isArr(v);if(arrFlag&&v.length>64)fail();const out=arrFlag?[]:{};if(memo)a(mSet,memo,[v,out]);let ks;try{ks=ok(v);}catch{fail();}if(ks.length>64)fail();for(let i=0;i<ks.length;i++){const k=ks[i];addBytes(k.length*2);let propVal;try{propVal=v[k];}catch{fail();}const sv=snap(propVal,depth+1);d(out,k,{value:sv,writable:false,enumerable:true,configurable:false});if(arrFlag&&out.length>64)fail();}try{x(out);}catch{}return out;};const val=snap(root,0);if(trList){for(let i=0;i<trList.length;i++){const ti=trList[i];if(isAB(ti)){copyAB(ti);}else if(!a(wh,outTrSeen,[ti])){a(wa,outTrSeen,[ti]);outTr[outTrLen++]=ti;}}}return{val,tr:outTrLen>0?sealTransferList(outTr,outTrLen):null};};const readTransfer=(raw,dictOnly,maxBytes)=>{if(raw===undefined||raw===null)return null;if(typeof raw!=="object"&&typeof raw!=="function")throw new T("Invalid transfer argument.");let seq=null;let iterFn;if(!dictOnly&&symIter){const directIter=raw[symIter];if(directIter!==undefined&&directIter!==null){if(typeof directIter!=="function")throw new T("Transfer list is not iterable.");seq=raw;iterFn=directIter;}}if(!seq){const tr=raw.transfer;if(tr===undefined||tr===null)return null;if(typeof tr!=="object"&&typeof tr!=="function")throw new T("Invalid transfer list.");iterFn=symIter?tr[symIter]:undefined;if(typeof iterFn!=="function")throw new T("Transfer list is not iterable.");seq=tr;}const it=a(iterFn,seq,[]);const items=oc(null);let len=0,tBytes=0;for(;;){const step=it.next();if(step.done)break;if(len>=4096)throw new T("Transfer list exceeds maximum size.");const item=step.value;if(isMP(item))throw new T("Transferring an AudioWorklet MessagePort is disabled.");if(isStream(item))throw new T("Transferring Web Streams from AudioWorklet is disabled.");if(maxBytes>0){tBytes+=bufBytes(item);if(tBytes>maxBytes)throw new R("AudioWorkletProcessor port.postMessage() transfer exceeds limit.");}items[len++]=item;}if(maxBytes>0&&len>0){let postBytes=0;for(let i=0;i<len;i++){postBytes+=bufBytes(items[i]);if(postBytes>maxBytes)throw new R("AudioWorkletProcessor port.postMessage() transfer exceeds limit.");}}return len===0?null:sealTransferList(items,len);};const attachStop=(inst)=>{if(!inst||typeof inst!=="object"||a(wh,attached,[inst]))return;a(wa,attached,[inst]);let port;try{port=typeof portGet==="function"?a(portGet,inst,[]):inst.port;}catch{return;}if(!port||typeof port!=="object")return;a(ms,portOwner,[port,inst]);const onMsg=(ev)=>{let ps;try{ps=ev&&typeof evPortsGet==="function"?a(evPortsGet,ev,[]):ev&&ev.ports;}catch{}if(ps&&ps.length>0){for(let i=0;i<ps.length;i++){try{if(typeof portClose==="function"&&ps[i])a(portClose,ps[i],[]);}catch{}}try{if(typeof stopImm==="function"&&ev)a(stopImm,ev,[]);}catch{}return;}let data;try{data=ev&&typeof evDataGet==="function"?a(evDataGet,ev,[]):ev&&ev.data;}catch{return;}if(data==="__omnisynth_stop__"){a(wa,stopped,[inst]);try{if(typeof stopImm==="function"&&ev)a(stopImm,ev,[]);}catch{}try{if(typeof portClose==="function")a(portClose,port,[]);}catch{}}};try{if(typeof addEL==="function")a(addEL,port,["message",onMsg]);else port.addEventListener("message",onMsg);if(typeof portStart==="function")a(portStart,port,[]);else if(typeof port.start==="function")port.start();}catch{}};if(mpProto&&typeof portClose==="function"){try{d(mpProto,"close",{value:function close(){if(this&&typeof this==="object"&&a(mg,portOwner,[this]))return;return a(portClose,this,[]);},writable:false,configurable:false,enumerable:true});}catch{}}if(mpProto&&typeof portPost==="function"){try{d(mpProto,"postMessage",{value:function postMessage(msg,opt){const owner=this&&typeof this==="object"?a(mg,portOwner,[this]):undefined;if(owner&&a(wh,stopped,[owner]))return;const cnt=(a(mg,postCounts,[this])||0)+1;if(cnt>64)throw new R("AudioWorkletProcessor port.postMessage() limit exceeded.");a(ms,postCounts,[this,cnt]);let sent=false;try{const seq=arguments.length<2||opt===undefined||opt===null?null:readTransfer(opt,false,65536);const snapRes=snapshotMsg(msg,65536,seq);sent=true;return snapRes.tr?a(portPost,this,[snapRes.val,snapRes.tr]):a(portPost,this,[snapRes.val]);}finally{if(!sent){const cur=a(mg,postCounts,[this])||0;a(ms,postCounts,[this,cur>0?cur-1:0]);}}},writable:false,configurable:false,enumerable:true});}catch{}}if(origSC){try{d(globalThis,"structuredClone",{value:function structuredClone(val,opt){if(arguments.length<2||opt===undefined||opt===null)return a(origSC,this,[val]);const seq=readTransfer(opt,true,0);if(!seq)return a(origSC,this,[val]);const cleanOpt=oc(null);cleanOpt.transfer=seq;return a(origSC,this,[val,cleanOpt]);},writable:false,configurable:false,enumerable:true});}catch{}}if(OrigAWP){const WrappedAWP=new P(OrigAWP,{construct(target,args,newTarget){const nt=newTarget===WrappedAWP?target:newTarget;const inst=c(target,args,nt);attachStop(inst);return inst;}});try{if(awpProto)d(awpProto,"constructor",{value:WrappedAWP,writable:false,configurable:false,enumerable:false});d(globalThis,"AudioWorkletProcessor",{value:WrappedAWP,writable:false,configurable:false,enumerable:false});}catch{}}for(const proto of [awpProto,mpProto,etProto,meProto,evProto]){if(!proto||typeof proto!=="object")continue;for(const k of ["port","addEventListener","removeEventListener","dispatchEvent","start","close","postMessage","data","ports","stopImmediatePropagation","stopPropagation"]){const desc=g(proto,k);if(!desc||desc.configurable===false)continue;try{if("value" in desc)d(proto,k,{value:desc.value,writable:false,configurable:false,enumerable:!!desc.enumerable});else d(proto,k,{get:desc.get,set:desc.set,configurable:false,enumerable:!!desc.enumerable});}catch{}}try{x(proto);}catch{}}d(globalThis,"registerProcessor",{value:function registerProcessor(name,ctor){if(typeof ctor!=="function")throw new T("AudioWorkletProcessor constructor must be a function.");const safeDescs=sanitizeParamDescs(ctor);let gatedProcess;class StoppableProcessor extends ctor{constructor(...args){super(...args);if(p(this)!==StoppableProcessor.prototype)throw new T("AudioWorkletProcessor constructor cannot override instance prototype.");if(a(wh,claimed,[this]))throw new T("AudioWorkletProcessor instance cannot be reused.");if(o(this,"process"))throw new T("AudioWorkletProcessor instance cannot define an own process property.");d(this,"process",{value:gatedProcess,writable:false,configurable:false,enumerable:false});a(wa,claimed,[this]);attachStop(this);}}const baseProto=p(StoppableProcessor.prototype);const origProcess=baseProto&&typeof baseProto.process==="function"?baseProto.process:null;if(typeof origProcess!=="function")throw new T("AudioWorkletProcessor prototype must define a callable process() method.");gatedProcess=function process(inputs,outputs,params){if(a(wh,stopped,[this]))return false;return a(origProcess,this,[inputs,outputs,params]);};try{x(gatedProcess);}catch{}d(StoppableProcessor.prototype,"process",{value:gatedProcess,writable:false,configurable:false,enumerable:false});d(StoppableProcessor,"parameterDescriptors",{value:safeDescs,writable:false,configurable:false,enumerable:false});try{x(StoppableProcessor.prototype);}catch{}try{x(StoppableProcessor);}catch{}return a(origReg,this,[name,StoppableProcessor]);},writable:false,configurable:false,enumerable:true});}catch{}}})();';

export interface WorkletGuardOptions {
  label?: string;
  prelude?: string;
  maxBytes?: number;
  maxModules?: number;
  maxConcurrent?: number;
  asyncEpoch?: {
    getEpoch: () => number;
    isActive?: () => boolean;
  };
  /** Optional host predicate identifying trusted AudioWorklet instances exempt from untrusted lifetime module exhaustion. */
  isTrustedWorklet?: (worklet: unknown) => boolean;
  /** Optional host hook invoked before an AudioWorklet.addModule() load begins (e.g. to track OfflineAudioContext worklet threads or reject drained contexts). */
  beforeAddModule?: (worklet: unknown) => void;
  /** Optional global property name for a one-time host-claimable controller (`{ markTrustedWorklet, setAsyncEpoch, setBeforeAddModule }`), deleted on first claim. */
  claimControlGlobal?: string;
  /** Optional same-origin pathname prefix (e.g. `"/strudel/"`) restricting HTTP(S) worklet module fetches. */
  allowedSameOriginPrefix?: string;
}

export interface WorkletGuardController {
  markTrustedWorklet(worklet: unknown): void;
  setAsyncEpoch(epoch: { getEpoch: () => number; isActive?: () => boolean } | undefined): void;
  setBeforeAddModule(fn: ((worklet: unknown) => void) | undefined): void;
}

export interface WorkletSpecifierSpan {
  value: string;
  start: number;
  end: number;
  hasAttributes: boolean;
}

export interface WorkletSourceSpan {
  start: number;
  end: number;
}

export interface WorkletModuleAnalysis {
  specifiers: WorkletSpecifierSpan[];
  importMetas: WorkletSourceSpan[];
}

export type WorkletModuleAnalyzer = (source: string) => WorkletModuleAnalysis;

/**
 * Build a primordial-safe lexical ES-module static import / re-export /
 * `import.meta` analyzer. Handles comments, single/double-quoted strings with
 * JS escapes, nested template literals, regex literals vs division (tracking
 * block vs object-literal braces, per-depth ternary colons, template
 * interpolations, and control-flow parens), side-effect/binding/defer/source
 * imports, `export *` / `export { ... } from`, and `import.meta`. Fails closed
 * on dynamic `import(...)`, unterminated literals, or malformed declarations.
 */
export function createWorkletModuleAnalyzer(): WorkletModuleAnalyzer {
  const _Error = Error;
  const _String = String;
  const _ObjectCreate = Object.create;
  const _ObjectDefineProperty = Object.defineProperty;
  const _ReflectApply = Reflect.apply;
  const setArrElem = <T>(arr: T[], idx: number, value: T): void => {
    _ObjectDefineProperty(arr, idx, { value, writable: true, enumerable: true, configurable: true });
  };
  const _parseInt = Number.parseInt;
  const _isNaN = Number.isNaN;
  const _fromCharCode = String.fromCharCode;
  const _fromCodePoint = String.fromCodePoint;
  const _charCodeAt = String.prototype.charCodeAt;
  const _slice = String.prototype.slice;

  const isWs = (c: number): boolean =>
    c === 32 ||
    c === 9 ||
    c === 10 ||
    c === 13 ||
    c === 11 ||
    c === 12 ||
    c === 160 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff;

  const isIdentStart = (c: number): boolean =>
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36 ||
    (c >= 128 && !isWs(c));

  const isIdentPart = (c: number): boolean =>
    isIdentStart(c) || (c >= 48 && c <= 57);

  const isHex = (c: number): boolean =>
    (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

  const isLineTerm = (c: number): boolean =>
    c === 10 || c === 13 || c === 0x2028 || c === 0x2029;

  const EXPR_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of [
    "return",
    "throw",
    "case",
    "delete",
    "void",
    "typeof",
    "in",
    "instanceof",
    "new",
    "await",
    "yield",
    "do",
    "else",
    "break",
    "continue",
    "debugger",
    "extends",
  ]) {
    EXPR_KEYWORDS[kw] = true;
  }

  const OBJ_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of [
    "return",
    "throw",
    "case",
    "delete",
    "void",
    "typeof",
    "in",
    "instanceof",
    "new",
    "await",
    "yield",
    "extends",
  ]) {
    OBJ_KEYWORDS[kw] = true;
  }

  const CONTROL_PAREN_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of ["if", "while", "with"]) {
    CONTROL_PAREN_KEYWORDS[kw] = true;
  }

  const BLOCK_AFTER_PAREN_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of ["if", "while", "for", "with", "catch", "switch"]) {
    BLOCK_AFTER_PAREN_KEYWORDS[kw] = true;
  }

  // ECMAScript reserved words and literals that can NEVER be a `BindingIdentifier` in
  // `let <BindingIdentifier>` or `var <BindingIdentifier>`. In sloppy mode, `let\ntrue\n/ ...`
  // terminates `let` via ASI and parses `true / ...` as division rather than an uninitialized
  // declaration followed by a RegExp literal.
  const NON_BINDING_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of [
    "true",
    "false",
    "null",
    "this",
    "super",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "finally",
    "for",
    "function",
    "if",
    "import",
    "in",
    "instanceof",
    "new",
    "return",
    "switch",
    "throw",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
  ]) {
    NON_BINDING_KEYWORDS[kw] = true;
  }

  const EXPR_PUNCT = _ObjectCreate(null) as Record<string, true>;
  for (const p of [
    "(",
    "[",
    "{",
    ",",
    ";",
    ":",
    "?",
    "??",
    "=",
    "!",
    "~",
    "&",
    "|",
    "^",
    "+",
    "-",
    "*",
    "/",
    "%",
    "<",
    ">",
    "=>",
  ]) {
    EXPR_PUNCT[p] = true;
  }

  const OBJ_PUNCT = _ObjectCreate(null) as Record<string, true>;
  for (const p of [
    "(",
    "[",
    ",",
    "?",
    "??",
    "...",
    "=",
    "!",
    "~",
    "&",
    "|",
    "^",
    "+",
    "-",
    "*",
    "/",
    "%",
    "<",
    ">",
  ]) {
    OBJ_PUNCT[p] = true;
  }

  const runPass = (
    source: string,
    forceRegexOffsets: Record<number, true> | null,
    recordAmbiguous: number[] | null,
    phaseOut: { phase: "lex" | "walk" },
    importExportStartsOut?: Record<number, true>,
    forceDivisionOffsets: Record<number, true> | null = null,
    recordAmbiguousDiv: number[] | null = null,
    forceBlockBraceOffsets: Record<number, true> | null = null,
    recordAmbiguousBrace: number[] | null = null,
    forcePostfixUpdateOffsets: Record<number, true> | null = null,
    recordAmbiguousPostfixUpdate: number[] | null = null,
  ): WorkletModuleAnalysis => {
    phaseOut.phase = "lex";
    const len = source.length;
    const ch = (idx: number): number => _ReflectApply(_charCodeAt, source, [idx]);
    const sub = (a: number, b: number): string => _ReflectApply(_slice, source, [a, b]);

    const canCloseRegexOnSameLine = (pos: number): boolean => {
      let k = pos + 1;
      let inCls = false;
      while (k < len) {
        const rc = ch(k);
        if (isLineTerm(rc)) return false;
        if (rc === 92) {
          k += 2;
          continue;
        }
        if (rc === 91) inCls = true;
        else if (rc === 93) inCls = false;
        else if (rc === 47 && !inCls) return true;
        k++;
      }
      return false;
    };

    const hasAmbiguousPostfixFollow = (pos: number): boolean => {
      let k = pos;
      let nl = false;
      while (k < len) {
        const nc = ch(k);
        if (isWs(nc)) {
          if (isLineTerm(nc)) nl = true;
          k++;
          continue;
        }
        if (nc === 47 && k + 1 < len) {
          const nc2 = ch(k + 1);
          if (nc2 === 47) {
            k += 2;
            while (k < len && !isLineTerm(ch(k))) k++;
            continue;
          }
          if (nc2 === 42) {
            k += 2;
            while (k < len) {
              const bc = ch(k);
              if (isLineTerm(bc)) nl = true;
              if (bc === 42 && k + 1 < len && ch(k + 1) === 47) {
                k += 2;
                break;
              }
              k++;
            }
            continue;
          }
          return true;
        }
        if (nc === 47) return true;
        if (nc === 60 && k + 3 < len && ch(k + 1) === 33 && ch(k + 2) === 45 && ch(k + 3) === 45) {
          k += 4;
          while (k < len && !isLineTerm(ch(k))) k++;
          continue;
        }
        if (nl) {
          if (nc === 123 || nc === 92) return true;
          if (isIdentStart(nc)) {
            const wStart = k;
            let wEnd = k + 1;
            while (wEnd < len && isIdentPart(ch(wEnd))) wEnd++;
            if (wEnd < len && ch(wEnd) === 92) return true;
            const w = sub(wStart, wEnd);
            return w === "function" || w === "class" || w === "async" || w === "let" || w === "var";
          }
        }
        return false;
      }
      return false;
    };

    type Tok = {
      kind: "ident" | "string" | "punct" | "other";
      value: string;
      depth: number;
      start: number;
      end: number;
    };
    const tokens: Record<number, Tok> = _ObjectCreate(null);
    let tokCount = 0;

    // Brace stack entries: "block" | "expr" | "expr-block" | "template"
    const braceStack: Record<number, string> = _ObjectCreate(null);
    // Record `parenLen + bracketDepth` at each `{` push so nested `(` / `[` inside an
    // object literal do not inherit object-literal `,` / `:` semantics.
    const braceContainerDepth: Record<number, number> = _ObjectCreate(null);
    // Marks `{` frames opened after `await` + LineTerminator (object literal / fn-expr / class-expr
    // in async/module context, or block / declaration in non-async script context) so a same-line `/`
    // immediately following the matching `}` is dual-verified as both division and RegExp literal.
    const braceAmbiguousClose: Record<number, boolean> = _ObjectCreate(null);
    let braceLen = 0;
    // Paren stack entries: "control" | "for" | "block-header" | "fn-expr-params" | "fn-expr-params-ambig" | "expr"
    const parenStack: Record<number, string> = _ObjectCreate(null);
    let parenLen = 0;
    const forCanBeOf: Record<number, boolean> = _ObjectCreate(null);
    const forBaseDepth: Record<number, number> = _ObjectCreate(null);
    // Tracks ES2025 `for (await using <ident> of ...)` headers per active `for` paren:
    // 0 = idle, 1 = saw `await` directly after `(`, 2 = saw same-line `await using`,
    // 3 = saw `await using <bindingIdent>` (next `of` is the `for-of` keyword).
    const forAwaitUsingState: Record<number, number> = _ObjectCreate(null);
    // Depths of pending `ClassExpression` headers whose opening `{` begins an expression class body.
    const classExprStack: Record<number, number> = _ObjectCreate(null);
    const classExprAmbigStack: Record<number, boolean> = _ObjectCreate(null);
    let classExprLen = 0;
    let bracketDepth = 0;
    // Track pending `?` ternary count per nesting depth so ternary colons
    // (`flag ? { a: 1 } : {}`) are distinguished accurately from labeled
    // statements (`label: {}`) and switch cases (`case 1: {}`).
    const ternaryStack: Record<number, number> = _ObjectCreate(null);
    ternaryStack[0] = 0;

    let exprAllowed = true;
    let prevKind: "none" | "ident" | "string" | "punct" | "other" = "none";
    let prevValue = "";
    let prevColonWasExpr = false;
    let prevWasObjKw = false;
    let prevWasAsiExprKw = false;
    let prevWasAwait = false;
    let prevWasBreakContinue = false;
    let prevWasMemberIdent = false;
    let prevWasExport = false;
    let prevWasExportDefault = false;
    let prevWasFor = false;
    let prevWasForAwait = false;
    let prevAsyncWasExpr = false;
    let prevAsyncFromAwaitNl = false;
    let prevParenWasFnExpr = false;
    let prevParenWasAmbigFnExpr = false;
    let prevClosedAmbiguousBrace = false;
    let prevWasModuleSpec = false;
    let prevWasPrefixUpdate = false;
    // Track `var` / `let` declarations so ASI-terminated uninitialized bindings
    // (`let x\n/re/`, `var a = 1, b\n/re/`, `export let z\n/re/`) allow a following RegExp literal:
    // 0 = idle
    // 1 = saw `var`/`let` or `,` at varDeclDepth (expecting binding ident -> 2, or `{`/`[` -> 3)
    // 2 = saw uninitialized binding ident at varDeclDepth (next `=` -> 3, `,` -> 1, `\n/` -> regex!)
    // 3 = inside initializer or destructuring pattern (`,`: -> 1, `;` or ASI statement boundary: -> 0)
    let varDeclState = 0;
    let varDeclDepth = 0;
    let varDeclCanEnd = false;
    let varDeclMultilineInit = false;
    let varDeclAmbiguous = false;
    const varDeclStateStack: Record<number, number> = _ObjectCreate(null);
    const varDeclDepthStack: Record<number, number> = _ObjectCreate(null);
    const varDeclCanEndStack: Record<number, boolean> = _ObjectCreate(null);
    const varDeclMultilineInitStack: Record<number, boolean> = _ObjectCreate(null);
    const varDeclAmbiguousStack: Record<number, boolean> = _ObjectCreate(null);
    // Exact top-level `import` / `export ... from` module-specifier state machine (`curDepth === 0`):
    // 0  = idle
    // 1  = saw `import` (next: string spec | `*` | `{` | `defer` | `source` | default ident)
    // 4  = saw `export` (next: `*` | `{`)
    // 10 = saw `import *` or `import x, *` or `import defer *` (next: `as`)
    // 11 = inside top-level `import { ... }` / `export { ... }` (closing `}` at depth 0 -> 20)
    // 12 = saw `import defaultIdent` (next: `,` | `from`)
    // 13 = saw `import * as` (next: binding ident -> 20)
    // 14 = saw `import defaultIdent,` (next: `*` | `{`)
    // 15 = saw `export *` (next: `as` | `from`)
    // 16 = saw `export * as` (next: ident or string export name -> 20)
    // 17 = saw `import defer` (next: `*` -> 10 | `,` -> 14 | `from` -> 30)
    // 18 = saw `import source` (next: `from` -> 30 | `,` -> 14 | binding ident -> 20)
    // 20 = clause complete; ONLY immediate `from` advances to 30, any other top-level token resets to 0
    // 30 = saw `from`; ONLY immediate string is a module specifier, any other top-level token resets to 0
    let moduleDeclState = 0;
    // State machine for `FunctionExpression` headers between `function` and `(`:
    // 0 = none, 1 = saw `function`, 2 = saw `*`, 3 = saw optional name.
    let fnExprHeader = 0;
    let fnExprFromAwaitNl = false;
    let prevWasAmbiguousForOf = false;
    let sawLineTerm = false;

    const resetTransientState = () => {
      prevWasObjKw = false;
      prevWasAsiExprKw = false;
      prevWasAwait = false;
      prevWasBreakContinue = false;
      prevWasMemberIdent = false;
      prevWasExport = false;
      prevWasExportDefault = false;
      prevWasFor = false;
      prevWasForAwait = false;
      prevAsyncWasExpr = false;
      prevAsyncFromAwaitNl = false;
      prevParenWasFnExpr = false;
      prevParenWasAmbigFnExpr = false;
      prevClosedAmbiguousBrace = false;
      prevWasModuleSpec = false;
      prevWasPrefixUpdate = false;
      prevWasAmbiguousForOf = false;
      fnExprHeader = 0;
      fnExprFromAwaitNl = false;
      sawLineTerm = false;
    };

    const isInForHeader = (): boolean =>
      parenLen > 0 &&
      parenStack[parenLen - 1] === "for" &&
      braceLen + bracketDepth === forBaseDepth[parenLen - 1];

    const abortPendingForAwaitUsing = () => {
      if (isInForHeader()) {
        const st = forAwaitUsingState[parenLen - 1];
        // When `st === 1` (`for (await` followed by `.` / `[`), `await` may be an IdentifierReference
        // in `for (await.x of /re/)` or `for (await[0] of /re/)`, so keep `forCanBeOf` intact.
        // Only `st === 2` (`for (await using` followed by a non-identifier) cannot be `for-of`.
        if (st === 2) {
          forCanBeOf[parenLen - 1] = false;
        }
        if (st) forAwaitUsingState[parenLen - 1] = 0;
      }
    };

    const isExprPosForFnClass = (): boolean => {
      if (prevWasExport || prevWasExportDefault) return false;
      if (
        braceLen > 0 &&
        braceStack[braceLen - 1] === "expr" &&
        braceContainerDepth[braceLen - 1] === parenLen + bracketDepth &&
        prevKind === "punct" &&
        (prevValue === "{" || prevValue === ",")
      ) {
        return false;
      }
      if (prevKind === "punct") {
        if (prevValue === ":") return prevColonWasExpr;
        if (prevValue === "++" || prevValue === "--") return prevWasPrefixUpdate;
        if (prevValue === ";") return isInForHeader();
        return prevValue === "${" || prevValue === "=>" || Boolean(OBJ_PUNCT[prevValue]);
      }
      return prevKind === "ident" && prevWasObjKw && !(prevWasAsiExprKw && sawLineTerm);
    };

    const pruneClassExprDepth = (depth: number) => {
      while (classExprLen > 0 && classExprStack[classExprLen - 1] > depth) {
        classExprLen--;
      }
    };

    let i = 0;
    // Skip leading shebang (`#!...`) if present.
    if (len >= 2 && ch(0) === 35 && ch(1) === 33) {
      i = 2;
      while (i < len && !isLineTerm(ch(i))) i++;
    }

    const pushTok = (kind: Tok["kind"], value: string, depth: number, start: number, end: number) => {
      if (kind !== "ident") abortPendingForAwaitUsing();
      const t = _ObjectCreate(null) as Tok;
      t.kind = kind;
      t.value = value;
      t.depth = depth;
      t.start = start;
      t.end = end;
      tokens[tokCount++] = t;
      if (importExportStartsOut && kind === "ident" && (value === "import" || value === "export")) {
        importExportStartsOut[start] = true;
      }
    };

    const readString = (quote: number): string => {
      i++; // consume opening quote
      let out = "";
      while (i < len) {
        const c = ch(i);
        if (c === quote) {
          i++;
          return out;
        }
        if (c === 10 || c === 13) {
          throw new _Error("Unterminated string literal in worklet module.");
        }
        if (c === 92) {
          i++;
          if (i >= len) throw new _Error("Unterminated escape sequence in worklet module.");
          const e = ch(i++);
          if (e === 13) {
            if (i < len && ch(i) === 10) i++;
          } else if (e === 10 || e === 0x2028 || e === 0x2029) {
            // line continuation
          } else if (e === 110) out += "\n";
          else if (e === 114) out += "\r";
          else if (e === 116) out += "\t";
          else if (e === 98) out += "\b";
          else if (e === 102) out += "\f";
          else if (e === 118) out += "\v";
          else if (e === 48) {
            if (i < len && ch(i) >= 48 && ch(i) <= 55) {
              throw new _Error("Legacy octal escape is not allowed in worklet module.");
            }
            out += "\0";
          } else if (e === 120) {
            if (i + 2 > len || !isHex(ch(i)) || !isHex(ch(i + 1))) {
              throw new _Error("Invalid hex escape in worklet module.");
            }
            out += _fromCharCode(_parseInt(sub(i, i + 2), 16));
            i += 2;
          } else if (e === 117) {
            if (i < len && ch(i) === 123) {
              i++;
              const start = i;
              while (i < len && ch(i) !== 125) {
                if (!isHex(ch(i))) throw new _Error("Invalid unicode escape in worklet module.");
                i++;
              }
              if (i >= len || i === start) throw new _Error("Invalid unicode escape in worklet module.");
              const cp = _parseInt(sub(start, i), 16);
              i++;
              if (_isNaN(cp) || cp > 0x10ffff) throw new _Error("Invalid unicode code point in worklet module.");
              out += _fromCodePoint(cp);
            } else {
              if (i + 4 > len || !isHex(ch(i)) || !isHex(ch(i + 1)) || !isHex(ch(i + 2)) || !isHex(ch(i + 3))) {
                throw new _Error("Invalid unicode escape in worklet module.");
              }
              out += _fromCharCode(_parseInt(sub(i, i + 4), 16));
              i += 4;
            }
          } else {
            out += _fromCharCode(e);
          }
        } else {
          out += _fromCharCode(c);
          i++;
        }
      }
      throw new _Error("Unterminated string literal in worklet module.");
    };

    const scanTemplateSegment = (): void => {
      while (i < len) {
        const c = ch(i);
        if (c === 96) {
          i++;
          resetTransientState();
          exprAllowed = false;
          prevKind = "other";
          prevValue = "`";
          return;
        }
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === 36 && i + 1 < len && ch(i + 1) === 123) {
          i += 2;
          braceContainerDepth[braceLen] = parenLen + bracketDepth;
          braceStack[braceLen++] = "template";
          ternaryStack[braceLen + parenLen + bracketDepth] = 0;
          resetTransientState();
          exprAllowed = true;
          prevKind = "punct";
          prevValue = "${";
          return;
        }
        i++;
      }
      throw new _Error("Unterminated template literal in worklet module.");
    };

    while (i < len) {
      const c = ch(i);
      if (isWs(c)) {
        if (isLineTerm(c)) sawLineTerm = true;
        i++;
        continue;
      }
      // Single-line comment
      if (c === 47 && i + 1 < len && ch(i + 1) === 47) {
        i += 2;
        while (i < len && !isLineTerm(ch(i))) i++;
        continue;
      }
      // Multi-line comment
      if (c === 47 && i + 1 < len && ch(i + 1) === 42) {
        i += 2;
        let closed = false;
        while (i + 1 < len) {
          if (ch(i) === 42 && ch(i + 1) === 47) {
            i += 2;
            closed = true;
            break;
          }
          if (isLineTerm(ch(i))) sawLineTerm = true;
          i++;
        }
        if (!closed) throw new _Error("Unterminated block comment in worklet module.");
        continue;
      }

      const curDepth = braceLen + parenLen + bracketDepth;

      // Track whether any newline occurred while inside a `var`/`let` initializer (state 3),
      // which is the only case where ASI could have terminated the declaration before a later `, y\n/`.
      if (sawLineTerm && varDeclState === 3) {
        varDeclMultilineInit = true;
      }

      // Regex literal vs division operator
      const regexViaVarDecl =
        !exprAllowed &&
        !(prevWasModuleSpec && sawLineTerm) &&
        varDeclState === 2 &&
        curDepth === varDeclDepth &&
        sawLineTerm &&
        (varDeclMultilineInit || varDeclAmbiguous);
      const forcedDiv = forceDivisionOffsets !== null && Boolean(forceDivisionOffsets[i]);
      const allowRegex =
        !forcedDiv &&
        (exprAllowed ||
          (prevWasModuleSpec && sawLineTerm) ||
          (varDeclState === 2 && curDepth === varDeclDepth && sawLineTerm) ||
          (forceRegexOffsets !== null && Boolean(forceRegexOffsets[i])));
      if (c === 47 && allowRegex) {
        const start = i;
        if (
          (regexViaVarDecl ||
            prevWasAmbiguousForOf ||
            (prevKind === "ident" && (prevValue === "await" || prevValue === "yield"))) &&
          recordAmbiguousDiv !== null
        ) {
          setArrElem(recordAmbiguousDiv, recordAmbiguousDiv.length, start);
        }
        i++;
        let inClass = false;
        let closed = false;
        while (i < len) {
          const rc = ch(i);
          if (isLineTerm(rc)) break;
          if (rc === 92) {
            i += 2;
            continue;
          }
          if (rc === 91) inClass = true;
          else if (rc === 93) inClass = false;
          else if (rc === 47 && !inClass) {
            i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) throw new _Error("Unterminated regular expression literal in worklet module.");
        while (i < len && isIdentPart(ch(i))) i++;
        pushTok("other", "/re/", curDepth, start, i);
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = true;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        resetTransientState();
        exprAllowed = false;
        prevKind = "other";
        prevValue = "/re/";
        continue;
      }
      if (c === 47 && (sawLineTerm || prevClosedAmbiguousBrace) && recordAmbiguous !== null && canCloseRegexOnSameLine(i)) {
        setArrElem(recordAmbiguous, recordAmbiguous.length, i);
      }

      // String literal
      if (c === 34 || c === 39) {
        const start = i;
        const strVal = readString(c);
        pushTok("string", strVal, curDepth, start, i);
        const isModuleSpec = curDepth === 0 && (moduleDeclState === 1 || moduleDeclState === 30);
        if (curDepth === 0) {
          moduleDeclState = moduleDeclState === 16 ? 20 : 0;
        }
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = true;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        resetTransientState();
        // A top-level `import "mod"` or `import/export ... from "mod"` module specifier can end via ASI
        // before a RegExp literal ONLY after a LineTerminator (`prevWasModuleSpec && sawLineTerm`).
        exprAllowed = false;
        prevWasModuleSpec = isModuleSpec;
        prevKind = "string";
        prevValue = strVal;
        continue;
      }

      // Template literal
      if (c === 96) {
        const start = i;
        i++;
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = true;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("other", "`", curDepth, start, i);
        scanTemplateSegment();
        continue;
      }

      // Numeric literal (strict ECMA-262 radix/decimal boundaries so `0xe-/re/` and `1..e-/re/`
      // never swallow `-`/`+` or a member-access `.` as part of the numeric literal).
      if ((c >= 48 && c <= 57) || (c === 46 && i + 1 < len && ch(i + 1) >= 48 && ch(i + 1) <= 57)) {
        const start = i;
        if (c === 48 && i + 1 < len) {
          const r = ch(i + 1);
          if (r === 120 || r === 88) {
            i += 2;
            while (i < len && (isHex(ch(i)) || ch(i) === 95)) i++;
            if (i < len && ch(i) === 110) i++;
          } else if (r === 98 || r === 66) {
            i += 2;
            while (i < len && (ch(i) === 48 || ch(i) === 49 || ch(i) === 95)) i++;
            if (i < len && ch(i) === 110) i++;
          } else if (r === 111 || r === 79) {
            i += 2;
            while (i < len && ((ch(i) >= 48 && ch(i) <= 55) || ch(i) === 95)) i++;
            if (i < len && ch(i) === 110) i++;
          } else {
            i++;
            while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
            let hasDotOrExp = false;
            if (i < len && ch(i) === 46) {
              hasDotOrExp = true;
              i++;
              while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
            }
            if (i < len && (ch(i) === 101 || ch(i) === 69)) {
              hasDotOrExp = true;
              i++;
              if (i < len && (ch(i) === 43 || ch(i) === 45)) i++;
              while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
            }
            if (!hasDotOrExp && i < len && ch(i) === 110) i++;
          }
        } else if (c === 46) {
          i++;
          while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
          if (i < len && (ch(i) === 101 || ch(i) === 69)) {
            i++;
            if (i < len && (ch(i) === 43 || ch(i) === 45)) i++;
            while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
          }
        } else {
          i++;
          while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
          let hasDotOrExp = false;
          if (i < len && ch(i) === 46) {
            hasDotOrExp = true;
            i++;
            while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
          }
          if (i < len && (ch(i) === 101 || ch(i) === 69)) {
            hasDotOrExp = true;
            i++;
            if (i < len && (ch(i) === 43 || ch(i) === 45)) i++;
            while (i < len && ((ch(i) >= 48 && ch(i) <= 57) || ch(i) === 95)) i++;
          }
          if (!hasDotOrExp && i < len && ch(i) === 110) i++;
        }
        pushTok("other", "0", curDepth, start, i);
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = true;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        resetTransientState();
        exprAllowed = false;
        prevKind = "other";
        prevValue = "0";
        continue;
      }

      // Identifier or keyword
      if (isIdentStart(c) || (c === 92 && i + 1 < len && ch(i + 1) === 117)) {
        const start = i;
        let hasUnicodeEscape = false;
        let decodedWord = "";
        let segStart = i;
        while (i < len) {
          const ic = ch(i);
          if (isIdentPart(ic)) {
            i++;
          } else if (ic === 92 && i + 1 < len && ch(i + 1) === 117) {
            hasUnicodeEscape = true;
            if (i > segStart) decodedWord += sub(segStart, i);
            i += 2;
            if (i < len && ch(i) === 123) {
              i++;
              const hexStart = i;
              while (i < len && ch(i) !== 125) {
                if (!isHex(ch(i))) {
                  throw new _Error("Invalid unicode escape in identifier in worklet module.");
                }
                i++;
              }
              if (i >= len || i === hexStart) {
                throw new _Error("Invalid unicode escape in identifier in worklet module.");
              }
              const cp = _parseInt(sub(hexStart, i), 16);
              i++;
              if (_isNaN(cp) || cp > 0x10ffff) {
                throw new _Error("Invalid unicode code point in identifier in worklet module.");
              }
              decodedWord += _fromCodePoint(cp);
            } else {
              if (
                i + 4 > len ||
                !isHex(ch(i)) ||
                !isHex(ch(i + 1)) ||
                !isHex(ch(i + 2)) ||
                !isHex(ch(i + 3))
              ) {
                throw new _Error("Invalid unicode escape in identifier in worklet module.");
              }
              decodedWord += _fromCharCode(_parseInt(sub(i, i + 4), 16));
              i += 4;
            }
            segStart = i;
          } else {
            break;
          }
        }
        const word = sub(start, i);
        if (hasUnicodeEscape) {
          if (i > segStart) decodedWord += sub(segStart, i);
        } else {
          decodedWord = word;
        }
        pushTok("ident", word, curDepth, start, i);
        const prevWasMember = prevKind === "punct" && (prevValue === "." || prevValue === "#");
        const inForHeader = isInForHeader();
        let isAwaitUsingBinding = false;
        let isAwaitUsingLead = false;
        if (inForHeader) {
          const awSt = forAwaitUsingState[parenLen - 1] || 0;
          if (!prevWasMember && prevKind === "punct" && prevValue === "(" && decodedWord === "await") {
            forAwaitUsingState[parenLen - 1] = 1;
            isAwaitUsingLead = true;
          } else if (awSt === 1) {
            if (!prevWasMember && !sawLineTerm && decodedWord === "using") {
              forAwaitUsingState[parenLen - 1] = 2;
              isAwaitUsingLead = true;
            } else {
              forAwaitUsingState[parenLen - 1] = 0;
              // `for (await of /re/)` is valid in non-async functions (strict & sloppy), so only
              // clear `forCanBeOf` when the identifier following `await` is not `of`.
              if (prevWasMember || word !== "of") {
                forCanBeOf[parenLen - 1] = false;
              }
            }
          } else if (awSt === 2) {
            if (!prevWasMember && !sawLineTerm) {
              // BindingIdentifier in `for (await using <ident> of ...)` may itself be `of`
              // (`for (await using of of /re/)`), so this token is not the `for-of` keyword.
              forAwaitUsingState[parenLen - 1] = 3;
              isAwaitUsingBinding = true;
            } else {
              forAwaitUsingState[parenLen - 1] = 0;
              forCanBeOf[parenLen - 1] = false;
            }
          } else if (awSt === 3) {
            forAwaitUsingState[parenLen - 1] = 0;
          }
        }
        const isForOf =
          !prevWasMember &&
          !isAwaitUsingBinding &&
          fnExprHeader !== 1 &&
          fnExprHeader !== 2 &&
          word === "of" &&
          inForHeader &&
          forCanBeOf[parenLen - 1] === true &&
          ((prevKind === "ident" &&
            (prevWasMemberIdent ||
              (prevValue !== "var" &&
                prevValue !== "let" &&
                prevValue !== "const" &&
                prevValue !== "class" &&
                prevValue !== "function" &&
                (!EXPR_KEYWORDS[prevValue] || prevValue === "await" || prevValue === "yield")))) ||
            (prevKind === "punct" && (prevValue === "]" || prevValue === "}" || prevValue === ")")));
        // `for (await of /...)` and `for (yield of /...)` are context-dependent: in non-async/non-generator
        // functions `of` is the `for-of` keyword (so `/` is RegExp), whereas in async/generator functions
        // `await of / 1` / `yield of / 1` parses `/` as division. Dual-verify `/` as division too.
        const isAmbiguousForOf =
          isForOf &&
          prevKind === "ident" &&
          !prevWasMemberIdent &&
          (prevValue === "await" || prevValue === "yield");
        if (
          inForHeader &&
          !isAwaitUsingLead &&
          (isForOf ||
            (!prevWasMember &&
              EXPR_KEYWORDS[word] &&
              word !== "new" &&
              word !== "extends" &&
              word !== "await" &&
              word !== "yield"))
        ) {
          forCanBeOf[parenLen - 1] = false;
        }
        const isExportDefault = !prevWasMember && word === "default" && prevWasExport;
        const isAwaitNlLead = prevKind === "ident" && prevWasAwait && sawLineTerm;
        const isFnExpr =
          !prevWasMember &&
          word === "function" &&
          (prevKind === "ident" && prevValue === "async" && !sawLineTerm
            ? prevAsyncWasExpr
            : isExprPosForFnClass());
        const isFnExprFromAwaitNl =
          isFnExpr &&
          (prevKind === "ident" && prevValue === "async" && !sawLineTerm
            ? prevAsyncFromAwaitNl
            : isAwaitNlLead);
        const isClassExpr = !prevWasMember && word === "class" && isExprPosForFnClass();
        const isClassExprFromAwaitNl = isClassExpr && isAwaitNlLead;
        const nextAsyncWasExpr = !prevWasMember && word === "async" && isExprPosForFnClass();
        const nextAsyncFromAwaitNl = nextAsyncWasExpr && isAwaitNlLead;
        const nextForAwait = !prevWasMember && decodedWord === "await" && prevWasFor;
        const isBreakContinueLabel = !prevWasMember && prevWasBreakContinue && !sawLineTerm;
        const nextBreakContinue = !prevWasMember && (word === "break" || word === "continue");
        const nextFnHeader = isFnExpr
          ? 1
          : fnExprHeader === 1 || fnExprHeader === 2
            ? 3
            : 0;
        const nextFnFromAwaitNl: boolean = isFnExpr
          ? isFnExprFromAwaitNl
          : nextFnHeader !== 0
            ? fnExprFromAwaitNl
            : false;
        if (curDepth === 0) {
          if (!prevWasMember && word === "import") {
            moduleDeclState = 1;
          } else if (!prevWasMember && word === "export") {
            moduleDeclState = 4;
          } else if (moduleDeclState === 1 && !prevWasMember) {
            moduleDeclState = word === "defer" ? 17 : word === "source" ? 18 : 12;
          } else if (moduleDeclState === 10 && !prevWasMember && word === "as") {
            moduleDeclState = 13;
          } else if (moduleDeclState === 13 && !prevWasMember) {
            moduleDeclState = 20;
          } else if (moduleDeclState === 12 && !prevWasMember && word === "from") {
            moduleDeclState = 30;
          } else if (moduleDeclState === 17 && !prevWasMember && word === "from") {
            moduleDeclState = 30;
          } else if (moduleDeclState === 18 && !prevWasMember) {
            moduleDeclState = word === "from" ? 30 : 20;
          } else if (moduleDeclState === 15 && !prevWasMember && word === "as") {
            moduleDeclState = 16;
          } else if (moduleDeclState === 15 && !prevWasMember && word === "from") {
            moduleDeclState = 30;
          } else if (moduleDeclState === 16 && !prevWasMember) {
            moduleDeclState = 20;
          } else if (moduleDeclState === 20 && !prevWasMember && word === "from") {
            // Per ECMAScript §16.2.3, `ExportDeclaration : export NamedExports FromClause` and
            // `ImportDeclaration` permit LineTerminators before `from`; ASI before `/` is gated by `sawLineTerm`.
            moduleDeclState = 30;
          } else {
            moduleDeclState = 0;
          }
        }
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 1 && !prevWasMember) {
            if (NON_BINDING_KEYWORDS[word]) {
              varDeclState = 0;
              varDeclCanEnd = false;
            } else {
              varDeclState = 2;
              varDeclCanEnd = true;
            }
          } else if (varDeclState === 3) {
            if (sawLineTerm && varDeclCanEnd && !prevWasMember && word !== "in" && word !== "instanceof") {
              varDeclState = 0;
              varDeclCanEnd = false;
            } else {
              varDeclCanEnd = prevWasMember || !EXPR_KEYWORDS[word] || word === "yield";
            }
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        const inStatementBlock =
          braceLen === 0
            ? parenLen === 0 && bracketDepth === 0
            : (braceStack[braceLen - 1] === "block" || braceStack[braceLen - 1] === "expr-block") &&
              braceContainerDepth[braceLen - 1] === parenLen + bracketDepth;
        // Per ECMA-262, `LexicalDeclaration` (`let`) is only valid in a `StatementList`
        // (start of input, after `;`, block `{`, block `}`, `export`, `case`/`default` `:`, or
        // ASI-terminated previous statement where `!exprAllowed`), NEVER after expression operators
        // (`!let`, `0 + let`) or single-statement headers (`if (0) let`, `else let`, `while (0) let`,
        // `for (...) let`, `with (1) let`, label `L: let`) where sloppy mode parses `let` as an
        // IdentifierReference. `var` is a reserved word and also valid in single-statement bodies.
        const isStmtListBoundary =
          prevKind === "none" ||
          prevWasExport ||
          (prevKind === "punct" && (prevValue === ";" || prevValue === "{" || (prevValue === "}" && exprAllowed))) ||
          (sawLineTerm && !exprAllowed);
        const isNonExprColon = prevKind === "punct" && prevValue === ":" && !prevColonWasExpr;
        const isSingleStmtHeader =
          (prevKind === "punct" && prevValue === ")" && exprAllowed) ||
          (prevKind === "ident" && !prevWasMemberIdent && (prevValue === "else" || prevValue === "do"));
        if (
          varDeclState === 0 &&
          !prevWasMember &&
          inStatementBlock &&
          moduleDeclState !== 11 &&
          ((word === "var" && (isStmtListBoundary || isNonExprColon || isSingleStmtHeader)) ||
            (word === "let" && (isStmtListBoundary || isNonExprColon)))
        ) {
          varDeclState = 1;
          varDeclDepth = curDepth;
          varDeclCanEnd = false;
          varDeclMultilineInit = false;
          // `:` outside an object literal may be either `case 0:` (StatementList) or a label `L:`
          // (single-statement context where sloppy `let` is an identifier); dual-verify newline `/`.
          varDeclAmbiguous = word === "let" && isNonExprColon;
        }
        if (isClassExpr) {
          classExprAmbigStack[classExprLen] = isClassExprFromAwaitNl;
          classExprStack[classExprLen++] = curDepth;
        }
        resetTransientState();
        exprAllowed =
          (!prevWasMember && Boolean(EXPR_KEYWORDS[word])) || isForOf || isExportDefault || isBreakContinueLabel;
        prevWasObjKw = (!prevWasMember && Boolean(OBJ_KEYWORDS[word])) || isForOf || isExportDefault;
        prevWasAsiExprKw = !prevWasMember && (word === "return" || word === "yield");
        prevWasAwait = !prevWasMember && word === "await";
        prevWasAmbiguousForOf = isAmbiguousForOf;
        prevWasBreakContinue = nextBreakContinue;
        prevWasMemberIdent = prevWasMember;
        prevWasExport = !prevWasMember && word === "export";
        prevWasExportDefault = isExportDefault;
        prevWasFor = !prevWasMember && word === "for";
        prevWasForAwait = nextForAwait;
        prevAsyncWasExpr = nextAsyncWasExpr;
        prevAsyncFromAwaitNl = nextAsyncFromAwaitNl;
        fnExprHeader = nextFnHeader;
        fnExprFromAwaitNl = nextFnFromAwaitNl;
        prevKind = "ident";
        prevValue = word;
        continue;
      }

      // Braces
      if (c === 123) {
        const start = i;
        pushTok("punct", "{", curDepth, start, start + 1);
        const isObjBrace =
          (prevKind === "punct" &&
            (prevValue === ":"
              ? prevColonWasExpr
              : prevValue === "++" || prevValue === "--"
                ? prevWasPrefixUpdate
                : prevValue === ";"
                  ? isInForHeader()
                  : prevValue === "${" || Boolean(OBJ_PUNCT[prevValue]))) ||
          (prevKind === "ident" && prevWasObjKw && !(prevWasAsiExprKw && sawLineTerm));
        const isAwaitNlObjBrace = prevKind === "ident" && prevWasAwait && sawLineTerm;
        const forcedBlockBrace = forceBlockBraceOffsets !== null && Boolean(forceBlockBraceOffsets[start]);
        if (isAwaitNlObjBrace && !forcedBlockBrace && recordAmbiguousBrace !== null) {
          setArrElem(recordAmbiguousBrace, recordAmbiguousBrace.length, start);
        }
        let braceKind = "block";
        let isAmbiguousClose = false;
        if (isObjBrace && !forcedBlockBrace) {
          braceKind = "expr";
          isAmbiguousClose = isAwaitNlObjBrace;
        } else if (prevParenWasFnExpr) {
          braceKind = "expr-block";
          isAmbiguousClose = prevParenWasAmbigFnExpr;
        } else if (classExprLen > 0 && classExprStack[classExprLen - 1] === curDepth) {
          classExprLen--;
          braceKind = "expr-block";
          isAmbiguousClose = Boolean(classExprAmbigStack[classExprLen]);
        }
        if (curDepth === 0) {
          if (moduleDeclState === 1 || moduleDeclState === 4 || moduleDeclState === 14) {
            moduleDeclState = 11;
          } else {
            moduleDeclState = 0;
          }
        }
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 1) {
            varDeclState = 3;
            varDeclCanEnd = false;
          } else if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = false;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        varDeclStateStack[braceLen] = varDeclState;
        varDeclDepthStack[braceLen] = varDeclDepth;
        varDeclCanEndStack[braceLen] = varDeclCanEnd;
        varDeclMultilineInitStack[braceLen] = varDeclMultilineInit;
        varDeclAmbiguousStack[braceLen] = varDeclAmbiguous;
        if (braceKind === "block" || braceKind === "expr-block") {
          varDeclState = 0;
          varDeclDepth = curDepth + 1;
          varDeclCanEnd = false;
          varDeclMultilineInit = false;
          varDeclAmbiguous = false;
        }
        braceContainerDepth[braceLen] = parenLen + bracketDepth;
        braceAmbiguousClose[braceLen] = isAmbiguousClose;
        braceStack[braceLen++] = braceKind;
        ternaryStack[braceLen + parenLen + bracketDepth] = 0;
        i++;
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "{";
        continue;
      }
      if (c === 125) {
        const start = i;
        i++;
        const hadBrace = braceLen > 0;
        const closedKind = hadBrace ? braceStack[--braceLen] : "block";
        const closedAmbiguous = hadBrace ? Boolean(braceAmbiguousClose[braceLen]) : false;
        const nextDepth = braceLen + parenLen + bracketDepth;
        pruneClassExprDepth(nextDepth);
        if (closedKind === "template") {
          scanTemplateSegment();
          continue;
        }
        if (hadBrace && (closedKind === "block" || closedKind === "expr-block")) {
          varDeclState = varDeclStateStack[braceLen] ?? 0;
          varDeclDepth = varDeclDepthStack[braceLen] ?? 0;
          varDeclCanEnd = varDeclCanEndStack[braceLen] ?? false;
          varDeclMultilineInit = varDeclMultilineInitStack[braceLen] ?? false;
          varDeclAmbiguous = varDeclAmbiguousStack[braceLen] ?? false;
        }
        if (nextDepth === 0) {
          moduleDeclState = moduleDeclState === 11 ? 20 : 0;
        }
        if (varDeclState !== 0) {
          if (nextDepth < varDeclDepth) {
            varDeclState = 0;
            varDeclCanEnd = false;
          } else if (nextDepth === varDeclDepth && varDeclState === 3) {
            varDeclCanEnd = true;
          }
        }
        pushTok("punct", "}", nextDepth, start, i);
        resetTransientState();
        exprAllowed = closedKind === "block";
        prevClosedAmbiguousBrace = closedAmbiguous;
        prevKind = "punct";
        prevValue = "}";
        continue;
      }

      // Parens
      if (c === 40) {
        const start = i;
        if (curDepth === 0 && moduleDeclState !== 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = false;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "(", curDepth, start, start + 1);
        let pKind = "expr";
        if (fnExprHeader > 0) {
          pKind = fnExprFromAwaitNl ? "fn-expr-params-ambig" : "fn-expr-params";
        } else if (prevKind === "ident" && !prevWasMemberIdent) {
          if (prevWasFor || prevWasForAwait) {
            pKind = "for";
            forCanBeOf[parenLen] = true;
            forBaseDepth[parenLen] = braceLen + bracketDepth;
            forAwaitUsingState[parenLen] = 0;
          } else if (CONTROL_PAREN_KEYWORDS[prevValue]) {
            pKind = "control";
          } else if (BLOCK_AFTER_PAREN_KEYWORDS[prevValue]) {
            pKind = "block-header";
          }
        }
        parenStack[parenLen++] = pKind;
        ternaryStack[braceLen + parenLen + bracketDepth] = 0;
        i++;
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "(";
        continue;
      }
      if (c === 41) {
        const start = i;
        i++;
        const closedParen = parenLen > 0 ? parenStack[--parenLen] : "expr";
        const nextDepth = braceLen + parenLen + bracketDepth;
        pruneClassExprDepth(nextDepth);
        if (varDeclState !== 0) {
          if (nextDepth < varDeclDepth) {
            varDeclState = 0;
            varDeclCanEnd = false;
          } else if (nextDepth === varDeclDepth && varDeclState === 3) {
            varDeclCanEnd = true;
          }
        }
        pushTok("punct", ")", nextDepth, start, i);
        resetTransientState();
        exprAllowed = closedParen === "control" || closedParen === "for";
        prevParenWasFnExpr = closedParen === "fn-expr-params" || closedParen === "fn-expr-params-ambig";
        prevParenWasAmbigFnExpr = closedParen === "fn-expr-params-ambig";
        prevKind = "punct";
        prevValue = ")";
        continue;
      }

      // Brackets
      if (c === 91) {
        const start = i;
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 1) {
            varDeclState = 3;
            varDeclCanEnd = false;
          } else if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd && exprAllowed)) {
            varDeclCanEnd = false;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "[", curDepth, start, start + 1);
        bracketDepth++;
        ternaryStack[braceLen + parenLen + bracketDepth] = 0;
        i++;
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "[";
        continue;
      }
      if (c === 93) {
        const start = i;
        if (bracketDepth > 0) bracketDepth--;
        i++;
        const nextDepth = braceLen + parenLen + bracketDepth;
        pruneClassExprDepth(nextDepth);
        if (nextDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0) {
          if (nextDepth < varDeclDepth) {
            varDeclState = 0;
            varDeclCanEnd = false;
          } else if (nextDepth === varDeclDepth && varDeclState === 3) {
            varDeclCanEnd = true;
          }
        }
        pushTok("punct", "]", nextDepth, start, i);
        resetTransientState();
        exprAllowed = false;
        prevKind = "punct";
        prevValue = "]";
        continue;
      }

      // Multi-char operators relevant to exprAllowed / ternary / punctuation
      if (c === 61 && i + 1 < len && ch(i + 1) === 62) {
        const start = i;
        i += 2;
        if (parenLen > 0 && parenStack[parenLen - 1] === "for" && braceLen + bracketDepth === forBaseDepth[parenLen - 1]) {
          forCanBeOf[parenLen - 1] = false;
        }
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd)) varDeclCanEnd = false;
          else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "=>", curDepth, start, i);
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "=>";
        continue;
      }
      if ((c === 43 && i + 1 < len && ch(i + 1) === 43) || (c === 45 && i + 1 < len && ch(i + 1) === 45)) {
        const start = i;
        const op = c === 43 ? "++" : "--";
        i += 2;
        if (parenLen > 0 && parenStack[parenLen - 1] === "for" && braceLen + bracketDepth === forBaseDepth[parenLen - 1]) {
          forCanBeOf[parenLen - 1] = false;
        }
        if (curDepth === 0) moduleDeclState = 0;
        // Postfix `++`/`--` has [no LineTerminator here], so `++`/`--` after a newline is always prefix.
        // Same-line `++`/`--` immediately after contextual `await`, `yield`, or `for (await|yield of`
        // can parse as either prefix (`await ++x`, `for (await of ++x)`) or postfix (`await++ / 1`,
        // `await++\n{} /re/`, `for (await of++ / 1; ...)`). Only dual-verify when the following token
        // can actually diverge lexically (`/` or newline-preceded `{`/declaration keyword) so benign
        // modules with >16 `await ++x` expressions are never rejected by the ambiguity budget.
        const isAmbiguousPrefixUpdate =
          !sawLineTerm &&
          (prevWasAmbiguousForOf ||
            (prevKind === "ident" && !prevWasMemberIdent && (prevValue === "await" || prevValue === "yield"))) &&
          hasAmbiguousPostfixFollow(i);
        const forcedPostfixUpdate = forcePostfixUpdateOffsets !== null && Boolean(forcePostfixUpdateOffsets[start]);
        if (isAmbiguousPrefixUpdate && !forcedPostfixUpdate && recordAmbiguousPostfixUpdate !== null) {
          setArrElem(recordAmbiguousPostfixUpdate, recordAmbiguousPostfixUpdate.length, start);
        }
        const isPrefixUpdate = !forcedPostfixUpdate && (exprAllowed || sawLineTerm);
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3 && !(sawLineTerm && varDeclCanEnd)) {
            // Postfix ++/-- on the same line keeps varDeclCanEnd; prefix ++/-- does not end initializer.
            varDeclCanEnd = !isPrefixUpdate;
          } else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", op, curDepth, start, i);
        resetTransientState();
        exprAllowed = isPrefixUpdate;
        prevWasPrefixUpdate = isPrefixUpdate;
        prevKind = "punct";
        prevValue = op;
        continue;
      }
      if (c === 46 && i + 2 < len && ch(i + 1) === 46 && ch(i + 2) === 46) {
        const start = i;
        i += 3;
        if (parenLen > 0 && parenStack[parenLen - 1] === "for" && braceLen + bracketDepth === forBaseDepth[parenLen - 1]) {
          forCanBeOf[parenLen - 1] = false;
        }
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3) varDeclCanEnd = false;
          else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "...", curDepth, start, i);
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "...";
        continue;
      }
      if (c === 63 && i + 1 < len && ch(i + 1) === 63) {
        const start = i;
        i += 2;
        if (parenLen > 0 && parenStack[parenLen - 1] === "for" && braceLen + bracketDepth === forBaseDepth[parenLen - 1]) {
          forCanBeOf[parenLen - 1] = false;
        }
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3) varDeclCanEnd = false;
          else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "??", curDepth, start, i);
        resetTransientState();
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "??";
        continue;
      }
      if (c === 63 && i + 1 < len && ch(i + 1) === 46 && !(i + 2 < len && ch(i + 2) >= 48 && ch(i + 2) <= 57)) {
        const start = i;
        i += 2;
        if (curDepth === 0) moduleDeclState = 0;
        if (varDeclState !== 0 && curDepth === varDeclDepth) {
          if (varDeclState === 3) varDeclCanEnd = false;
          else {
            varDeclState = 0;
            varDeclCanEnd = false;
          }
        }
        pushTok("punct", "?.", curDepth, start, i);
        resetTransientState();
        exprAllowed = false;
        prevKind = "punct";
        prevValue = ".";
        continue;
      }

      const start = i;
      const p = _fromCharCode(c);
      i++;
      pushTok("punct", p, curDepth, start, i);
      if (curDepth === 0) {
        if (c === 42 /* * */ && (moduleDeclState === 1 || moduleDeclState === 14 || moduleDeclState === 17)) {
          moduleDeclState = 10;
        } else if (c === 42 /* * */ && moduleDeclState === 4) {
          moduleDeclState = 15;
        } else if (c === 44 /* , */ && (moduleDeclState === 12 || moduleDeclState === 17 || moduleDeclState === 18)) {
          moduleDeclState = 14;
        } else {
          moduleDeclState = 0;
        }
      }
      if (varDeclState !== 0 && curDepth === varDeclDepth) {
        if (c === 59 /* ; */) {
          varDeclState = 0;
          varDeclCanEnd = false;
        } else if (c === 44 /* , */ && (varDeclState === 2 || varDeclState === 3)) {
          varDeclState = 1;
          varDeclCanEnd = false;
        } else if (c === 61 /* = */ && varDeclState === 2) {
          varDeclState = 3;
          varDeclCanEnd = false;
        } else if (
          varDeclState === 3 &&
          !(
            sawLineTerm &&
            varDeclCanEnd &&
            (c === 33 /* ! */ ||
              c === 126 /* ~ */ ||
              c === 35 /* # */ ||
              c === 64 /* @ */ ||
              (exprAllowed && (c === 43 /* + */ || c === 45 /* - */)))
          )
        ) {
          varDeclCanEnd = false;
        } else {
          varDeclState = 0;
          varDeclCanEnd = false;
        }
      }
      if (
        parenLen > 0 &&
        parenStack[parenLen - 1] === "for" &&
        braceLen + bracketDepth === forBaseDepth[parenLen - 1] &&
        c !== 46 /* . */ &&
        c !== 35 /* # */ &&
        !(c === 42 /* * */ && fnExprHeader === 1)
      ) {
        forCanBeOf[parenLen - 1] = false;
      }
      const nextFnHeader = c === 42 && fnExprHeader === 1 ? 2 : 0;
      const nextFnFromAwaitNl = nextFnHeader !== 0 ? fnExprFromAwaitNl : false;
      if (c === 59) {
        pruneClassExprDepth(curDepth);
      } else if (c === 63) {
        ternaryStack[curDepth] = (ternaryStack[curDepth] || 0) + 1;
      } else if (c === 58) {
        const hasTernary = (ternaryStack[curDepth] || 0) > 0;
        const inObj =
          braceLen > 0 &&
          braceStack[braceLen - 1] === "expr" &&
          braceContainerDepth[braceLen - 1] === parenLen + bracketDepth;
        if (hasTernary) {
          ternaryStack[curDepth]--;
          prevColonWasExpr = true;
        } else {
          prevColonWasExpr = inObj;
        }
      }
      resetTransientState();
      fnExprHeader = nextFnHeader;
      fnExprFromAwaitNl = nextFnFromAwaitNl;
      exprAllowed = Boolean(EXPR_PUNCT[p]);
      prevKind = "punct";
      prevValue = p;
    }

    if (braceLen !== 0 || parenLen !== 0 || bracketDepth !== 0) {
      throw new _Error("Unbalanced delimiters in worklet module.");
    }

    phaseOut.phase = "walk";

    // Walk token stream for static import / re-export declarations, `import.meta`, and dynamic `import()`.
    const specifiers: WorkletSpecifierSpan[] = [];
    let specCount = 0;
    const importMetas: WorkletSourceSpan[] = [];
    let metaCount = 0;

    const pushSpec = (tokIdx: number) => {
      const tok = tokens[tokIdx];
      const next = tokIdx + 1 < tokCount ? tokens[tokIdx + 1] : null;
      const next2 = tokIdx + 2 < tokCount ? tokens[tokIdx + 2] : null;
      const hasAttributes =
        next !== null &&
        next.kind === "ident" &&
        (next.value === "with" || next.value === "assert") &&
        next2 !== null &&
        next2.kind === "punct" &&
        next2.value === "{";
      const s = _ObjectCreate(null) as WorkletSpecifierSpan;
      s.value = tok.value;
      s.start = tok.start;
      s.end = tok.end;
      s.hasAttributes = hasAttributes;
      setArrElem(specifiers, specCount++, s);
    };

    const pushMeta = (start: number, end: number) => {
      const m = _ObjectCreate(null) as WorkletSourceSpan;
      m.start = start;
      m.end = end;
      setArrElem(importMetas, metaCount++, m);
    };

    const skipBalancedBraces = (idx: number): number => {
      if (idx >= tokCount || tokens[idx].kind !== "punct" || tokens[idx].value !== "{") return idx;
      let d = 1;
      let k = idx + 1;
      while (k < tokCount && d > 0) {
        if (tokens[k].kind === "punct") {
          if (tokens[k].value === "{") d++;
          else if (tokens[k].value === "}") d--;
        }
        k++;
      }
      if (d !== 0) throw new _Error("Malformed brace block in worklet module declaration.");
      return k;
    };

    for (let t = 0; t < tokCount; t++) {
      const tok = tokens[t];
      const prev = t > 0 ? tokens[t - 1] : null;
      const isPropAccess =
        prev !== null && prev.kind === "punct" && (prev.value === "." || prev.value === "?." || prev.value === "#");

      if (tok.kind === "ident" && tok.value === "import" && !isPropAccess) {
        if (t + 1 < tokCount && tokens[t + 1].kind === "punct" && tokens[t + 1].value === "(") {
          throw new _Error("Dynamic import() is disabled in worklet modules.");
        }
        if (t + 1 < tokCount && tokens[t + 1].kind === "punct" && tokens[t + 1].value === ".") {
          if (t + 2 < tokCount && tokens[t + 2].kind === "ident" && tokens[t + 2].value === "meta") {
            pushMeta(tok.start, tokens[t + 2].end);
            t += 2;
            continue;
          }
          throw new _Error("Unsupported import meta property in worklet module.");
        }
      }

      if (tok.depth !== 0 || isPropAccess || tok.kind !== "ident") continue;

      if (tok.value === "import") {
        if (t + 1 >= tokCount) throw new _Error("Malformed import declaration in worklet module.");
        const next = tokens[t + 1];
        if (next.kind === "string") {
          pushSpec(t + 1);
          t += 1;
          continue;
        }
        // Static import clause (`import x from "s"`, `import from from "s"`, `import { ... } from "s"`, `import * as ns from "s"`, `import defer/source ...`).
        let k = t + 1;
        let found = false;
        while (k < tokCount) {
          const cur = tokens[k];
          if (cur.kind === "punct" && cur.value === "{") {
            k = skipBalancedBraces(k);
            continue;
          }
          if (cur.kind === "punct" && cur.value === ";") break;
          if (cur.kind === "ident" && cur.value === "from" && k + 1 < tokCount && tokens[k + 1].kind === "string") {
            pushSpec(k + 1);
            t = k + 1;
            found = true;
            break;
          }
          k++;
        }
        if (!found) {
          throw new _Error("Unsupported or malformed import declaration in worklet module.");
        }
      } else if (tok.value === "export") {
        if (t + 1 >= tokCount) continue;
        const next = tokens[t + 1];
        if (next.kind === "punct" && next.value === "*") {
          // `export * from "s"` or `export * as ns from "s"` or `export * as "ns" from "s"`
          let k = t + 2;
          let found = false;
          while (k < tokCount) {
            const cur = tokens[k];
            if (cur.kind === "punct" && cur.value === ";") break;
            if (cur.kind === "ident" && cur.value === "from" && k + 1 < tokCount && tokens[k + 1].kind === "string") {
              pushSpec(k + 1);
              t = k + 1;
              found = true;
              break;
            }
            k++;
          }
          if (!found) {
            throw new _Error("Unsupported or malformed export-star declaration in worklet module.");
          }
        } else if (next.kind === "punct" && next.value === "{") {
          const after = skipBalancedBraces(t + 1);
          if (after < tokCount && tokens[after].kind === "ident" && tokens[after].value === "from") {
            if (after + 1 >= tokCount || tokens[after + 1].kind !== "string") {
              throw new _Error("Malformed export-from declaration in worklet module.");
            }
            pushSpec(after + 1);
            t = after + 1;
          }
        }
      }
    }

    const out = _ObjectCreate(null) as WorkletModuleAnalysis;
    out.specifiers = specifiers;
    out.importMetas = importMetas;
    return out;
  };

  const analysesEqual = (a: WorkletModuleAnalysis, b: WorkletModuleAnalysis): boolean => {
    if (a.specifiers.length !== b.specifiers.length || a.importMetas.length !== b.importMetas.length) {
      return false;
    }
    for (let k = 0; k < a.specifiers.length; k++) {
      const sa = a.specifiers[k];
      const sb = b.specifiers[k];
      if (
        sa.value !== sb.value ||
        sa.start !== sb.start ||
        sa.end !== sb.end ||
        sa.hasAttributes !== sb.hasAttributes
      ) {
        return false;
      }
    }
    for (let k = 0; k < a.importMetas.length; k++) {
      const ma = a.importMetas[k];
      const mb = b.importMetas[k];
      if (ma.start !== mb.start || ma.end !== mb.end) {
        return false;
      }
    }
    return true;
  };

  return function analyzeWorkletModule(source: string): WorkletModuleAnalysis {
    const ambiguous: number[] = [];
    const ambiguousDiv: number[] = [];
    const ambiguousBrace: number[] = [];
    const ambiguousPostfix: number[] = [];
    const primaryPhase: { phase: "lex" | "walk" } = { phase: "lex" };
    const primaryImportExport: Record<number, true> = _ObjectCreate(null);
    const primary = runPass(
      source,
      null,
      ambiguous,
      primaryPhase,
      primaryImportExport,
      null,
      ambiguousDiv,
      null,
      ambiguousBrace,
      null,
      ambiguousPostfix,
    );
    if (
      ambiguous.length === 0 &&
      ambiguousDiv.length === 0 &&
      ambiguousBrace.length === 0 &&
      ambiguousPostfix.length === 0
    ) {
      return primary;
    }
    if (
      ambiguous.length > 16 ||
      ambiguousDiv.length > 16 ||
      ambiguousBrace.length > 16 ||
      ambiguousPostfix.length > 16
    ) {
      throw new _Error("Too many ambiguous newline division/RegExp tokens in worklet module.");
    }
    const MAX_VERIFY_PASSES = 32;
    const seenOffsetKeys: Record<string, true> = _ObjectCreate(null);
    const queue: Array<{ regex: number[]; div: number[]; blockBrace: number[]; postfixUpdate: number[] }> = [];
    let qHead = 0;
    const sortUnique = (list: number[]): number[] => {
      // Insertion-sort small offset list (<= 16 entries) without relying on Array.prototype.sort.
      const sorted: number[] = [];
      for (let k = 0; k < list.length; k++) {
        const val = list[k];
        let dup = false;
        let pos = sorted.length;
        for (let m = 0; m < sorted.length; m++) {
          if (sorted[m] === val) {
            dup = true;
            break;
          }
          if (sorted[m] > val) {
            pos = m;
            break;
          }
        }
        if (dup) continue;
        for (let m = sorted.length; m > pos; m--) setArrElem(sorted, m, sorted[m - 1]);
        setArrElem(sorted, pos, val);
      }
      return sorted;
    };
    const enqueue = (regexList: number[], divList: number[], braceList: number[], postfixList: number[]) => {
      const sortedRegex = sortUnique(regexList);
      const sortedDiv = sortUnique(divList);
      const sortedBrace = sortUnique(braceList);
      const sortedPostfix = sortUnique(postfixList);
      if (
        sortedRegex.length === 0 &&
        sortedDiv.length === 0 &&
        sortedBrace.length === 0 &&
        sortedPostfix.length === 0
      ) {
        return;
      }
      if (
        sortedRegex.length > 16 ||
        sortedDiv.length > 16 ||
        sortedBrace.length > 16 ||
        sortedPostfix.length > 16
      ) {
        throw new _Error("Too many ambiguous newline division/RegExp tokens in worklet module.");
      }
      let key = "r:";
      for (let k = 0; k < sortedRegex.length; k++) {
        key += (k > 0 ? "," : "") + _String(sortedRegex[k]);
      }
      key += "|d:";
      for (let k = 0; k < sortedDiv.length; k++) {
        key += (k > 0 ? "," : "") + _String(sortedDiv[k]);
      }
      key += "|b:";
      for (let k = 0; k < sortedBrace.length; k++) {
        key += (k > 0 ? "," : "") + _String(sortedBrace[k]);
      }
      key += "|p:";
      for (let k = 0; k < sortedPostfix.length; k++) {
        key += (k > 0 ? "," : "") + _String(sortedPostfix[k]);
      }
      if (seenOffsetKeys[key]) return;
      seenOffsetKeys[key] = true;
      setArrElem(queue, queue.length, {
        regex: sortedRegex,
        div: sortedDiv,
        blockBrace: sortedBrace,
        postfixUpdate: sortedPostfix,
      });
    };

    if (ambiguous.length > 1) enqueue(ambiguous, [], [], []);
    for (let k = 0; k < ambiguous.length; k++) enqueue([ambiguous[k]], [], [], []);
    if (ambiguousDiv.length > 1) enqueue([], ambiguousDiv, [], []);
    for (let k = 0; k < ambiguousDiv.length; k++) enqueue([], [ambiguousDiv[k]], [], []);
    if (ambiguousBrace.length > 1) enqueue([], [], ambiguousBrace, []);
    for (let k = 0; k < ambiguousBrace.length; k++) enqueue([], [], [ambiguousBrace[k]], []);
    if (ambiguousPostfix.length > 1) enqueue([], [], [], ambiguousPostfix);
    for (let k = 0; k < ambiguousPostfix.length; k++) enqueue([], [], [], [ambiguousPostfix[k]]);

    let passes = 0;
    while (qHead < queue.length) {
      if (++passes > MAX_VERIFY_PASSES) {
        throw new _Error("Too many ambiguous newline division/RegExp verification passes in worklet module.");
      }
      const item = queue[qHead++];
      const regexOffsets: Record<number, true> | null = item.regex.length > 0 ? _ObjectCreate(null) : null;
      if (regexOffsets) {
        for (let k = 0; k < item.regex.length; k++) regexOffsets[item.regex[k]] = true;
      }
      const divOffsets: Record<number, true> | null = item.div.length > 0 ? _ObjectCreate(null) : null;
      if (divOffsets) {
        for (let k = 0; k < item.div.length; k++) divOffsets[item.div[k]] = true;
      }
      const blockBraceOffsets: Record<number, true> | null = item.blockBrace.length > 0 ? _ObjectCreate(null) : null;
      if (blockBraceOffsets) {
        for (let k = 0; k < item.blockBrace.length; k++) blockBraceOffsets[item.blockBrace[k]] = true;
      }
      const postfixUpdateOffsets: Record<number, true> | null =
        item.postfixUpdate.length > 0 ? _ObjectCreate(null) : null;
      if (postfixUpdateOffsets) {
        for (let k = 0; k < item.postfixUpdate.length; k++) postfixUpdateOffsets[item.postfixUpdate[k]] = true;
      }
      const altPhase: { phase: "lex" | "walk" } = { phase: "lex" };
      const discovered: number[] = [];
      const discoveredDiv: number[] = [];
      const discoveredBrace: number[] = [];
      const discoveredPostfix: number[] = [];
      const altImportExport: Record<number, true> = _ObjectCreate(null);
      const appendOne = (base: number[], extra: number): number[] => {
        const out: number[] = [];
        for (let k = 0; k < base.length; k++) setArrElem(out, out.length, base[k]);
        setArrElem(out, out.length, extra);
        return out;
      };
      const enqueueDiscovered = (): void => {
        if (
          discovered.length === 0 &&
          discoveredDiv.length === 0 &&
          discoveredBrace.length === 0 &&
          discoveredPostfix.length === 0
        ) {
          return;
        }
        const nextRegex: number[] = [];
        for (let k = 0; k < item.regex.length; k++) setArrElem(nextRegex, nextRegex.length, item.regex[k]);
        const nextDiv: number[] = [];
        for (let k = 0; k < item.div.length; k++) setArrElem(nextDiv, nextDiv.length, item.div[k]);
        const nextBrace: number[] = [];
        for (let k = 0; k < item.blockBrace.length; k++) setArrElem(nextBrace, nextBrace.length, item.blockBrace[k]);
        const nextPostfix: number[] = [];
        for (let k = 0; k < item.postfixUpdate.length; k++) {
          setArrElem(nextPostfix, nextPostfix.length, item.postfixUpdate[k]);
        }
        const addedRegex: number[] = [];
        const addedDiv: number[] = [];
        const addedBrace: number[] = [];
        const addedPostfix: number[] = [];
        for (let k = 0; k < discovered.length; k++) {
          const off = discovered[k];
          if (!(regexOffsets && regexOffsets[off]) && !(divOffsets && divOffsets[off])) {
            setArrElem(nextRegex, nextRegex.length, off);
            setArrElem(addedRegex, addedRegex.length, off);
          }
        }
        for (let k = 0; k < discoveredDiv.length; k++) {
          const off = discoveredDiv[k];
          if (!(divOffsets && divOffsets[off]) && !(regexOffsets && regexOffsets[off])) {
            setArrElem(nextDiv, nextDiv.length, off);
            setArrElem(addedDiv, addedDiv.length, off);
          }
        }
        for (let k = 0; k < discoveredBrace.length; k++) {
          const off = discoveredBrace[k];
          if (!(blockBraceOffsets && blockBraceOffsets[off])) {
            setArrElem(nextBrace, nextBrace.length, off);
            setArrElem(addedBrace, addedBrace.length, off);
          }
        }
        for (let k = 0; k < discoveredPostfix.length; k++) {
          const off = discoveredPostfix[k];
          if (!(postfixUpdateOffsets && postfixUpdateOffsets[off])) {
            setArrElem(nextPostfix, nextPostfix.length, off);
            setArrElem(addedPostfix, addedPostfix.length, off);
          }
        }
        if (
          addedRegex.length > 0 ||
          addedDiv.length > 0 ||
          addedBrace.length > 0 ||
          addedPostfix.length > 0
        ) {
          enqueue(nextRegex, nextDiv, nextBrace, nextPostfix);
          if (addedRegex.length + addedDiv.length + addedBrace.length + addedPostfix.length > 1) {
            for (let k = 0; k < addedRegex.length; k++) {
              enqueue(appendOne(item.regex, addedRegex[k]), item.div, item.blockBrace, item.postfixUpdate);
            }
            for (let k = 0; k < addedDiv.length; k++) {
              enqueue(item.regex, appendOne(item.div, addedDiv[k]), item.blockBrace, item.postfixUpdate);
            }
            for (let k = 0; k < addedBrace.length; k++) {
              enqueue(item.regex, item.div, appendOne(item.blockBrace, addedBrace[k]), item.postfixUpdate);
            }
            for (let k = 0; k < addedPostfix.length; k++) {
              enqueue(item.regex, item.div, item.blockBrace, appendOne(item.postfixUpdate, addedPostfix[k]));
            }
          }
        }
      };
      let alt: WorkletModuleAnalysis;
      try {
        alt = runPass(
          source,
          regexOffsets,
          discovered,
          altPhase,
          altImportExport,
          divOffsets,
          discoveredDiv,
          blockBraceOffsets,
          discoveredBrace,
          postfixUpdateOffsets,
          discoveredPostfix,
        );
      } catch (err) {
        if (altPhase.phase === "walk") throw err;
        // Fail closed if forcing an alternate `/` parse revealed any `import`/`export` token absent
        // from the primary token stream, even when a subsequent token triggers a lex error.
        for (const posKey in altImportExport) {
          if (!primaryImportExport[posKey as unknown as number]) {
            throw new _Error("Ambiguous newline division/RegExp literal in worklet module.");
          }
        }
        // If forcing these offsets uncovered additional ambiguous `/` or `await\n{` tokens
        // previously hidden inside a fake comment/string/regex, iteratively verify with them too.
        enqueueDiscovered();
        continue;
      }
      if (!analysesEqual(primary, alt)) {
        throw new _Error("Ambiguous newline division/RegExp literal in worklet module.");
      }
      // Even when the alternate pass succeeded cleanly, enqueue any newly revealed ambiguous
      // offsets so chained ambiguous tokens cannot mask a hidden static/dynamic import.
      enqueueDiscovered();
    }
    return primary;
  };
}

const defaultAnalyzer: WorkletModuleAnalyzer = createWorkletModuleAnalyzer();

export function extractWorkletModuleSpecifiers(source: string): string[] {
  return defaultAnalyzer(source).specifiers.map((s) => s.value);
}

/**
 * Install the hardened, non-configurable `Worklet.prototype.addModule` +
 * `AudioWorklet.prototype.addModule` wrapper. Fetches and validates every
 * transitive static ES module dependency ONCE (enforcing origin/scheme,
 * `redirect: "error"`, `WorkletOptions.credentials`, aggregate byte/module
 * bounds, and acyclic dependency rewriting), materializes the exact validated
 * bytes into linked `blob:` modules preserving relative resolution and
 * `import.meta.url`, and evaluates `opts.prelude` strictly first.
 */
export function installWorkletAddModuleGuard(
  createAnalyzer: () => WorkletModuleAnalyzer,
  opts: WorkletGuardOptions = {},
): WorkletGuardController | null {
  const _String = String;
  const _Number = Number;
  const _isFinite = Number.isFinite;
  const _Error = Error;
  const _TypeError = TypeError;
  const _JSONStringify = JSON.stringify;
  const _ObjectCreate = Object.create;
  const _ObjectDefineProperty = Object.defineProperty;
  const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const _ObjectGetPrototypeOf = Object.getPrototypeOf;
  const _ObjectIsPrototypeOf = Object.prototype.isPrototypeOf;

  // Check for Worklet/AudioWorklet before probing fetch/Response/Headers so non-browser
  // realms (e.g. Node 22 where `Response`/`Headers` are lazy getters that instantiate
  // undici's llhttp WASM) return early after `WebAssembly` has been disabled.
  const workletProto =
    typeof (globalThis as { Worklet?: { prototype?: object } }).Worklet === "function"
      ? (globalThis as unknown as { Worklet: { prototype: object } }).Worklet.prototype
      : undefined;
  const audioWorkletProto = typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;
  const audioWorkletPortGet = audioWorkletProto
    ? _ObjectGetOwnPropertyDescriptor(audioWorkletProto, "port")?.get
    : undefined;
  const blockedCssWorklets: unknown[] = [];
  if (typeof CSS !== "undefined" && CSS && (typeof CSS === "object" || typeof CSS === "function")) {
    for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet"] as const) {
      try {
        const w = (CSS as unknown as Record<string, unknown>)[key];
        if (w && typeof w === "object") blockedCssWorklets[blockedCssWorklets.length] = w;
      } catch {
        /* ignore */
      }
    }
  }
  const primaryWorkletProto = workletProto ?? audioWorkletProto;
  if (!primaryWorkletProto) return null;

  const addDesc =
    _ObjectGetOwnPropertyDescriptor(primaryWorkletProto, "addModule") ??
    (audioWorkletProto ? _ObjectGetOwnPropertyDescriptor(audioWorkletProto, "addModule") : undefined);
  if (!addDesc || typeof addDesc.value !== "function" || addDesc.configurable === false) return null;

  const _ReflectApply = Reflect.apply;
  const _ReflectDeleteProperty = Reflect.deleteProperty;
  const _Promise = Promise;
  const _PromiseThen = Promise.prototype.then;
  const safePromiseThen = <T, R1 = T, R2 = never>(
    promise: PromiseLike<T>,
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> => {
    let shadowed = false;
    let prevDesc: PropertyDescriptor | undefined;
    let hadOwn = false;
    try {
      if (promise && typeof promise === "object") {
        prevDesc = _ObjectGetOwnPropertyDescriptor(promise, "constructor");
        hadOwn = prevDesc !== undefined;
        if (!prevDesc || prevDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(promise, "constructor", {
              value: undefined,
              configurable: true,
              writable: true,
              enumerable: false,
            });
            shadowed = true;
          } catch {
            /* non-extensible promise */
          }
        }
      }
      return _ReflectApply(_PromiseThen, promise, [onFulfilled, onRejected]) as Promise<R1 | R2>;
    } finally {
      if (shadowed) {
        try {
          if (hadOwn && prevDesc) {
            _ObjectDefineProperty(promise, "constructor", prevDesc);
          } else {
            _ReflectDeleteProperty(promise, "constructor");
          }
        } catch {
          /* ignore */
        }
      }
    }
  };
  const _SymbolIterator = Symbol.iterator;
  const _Set = Set;
  const _SetHas = Set.prototype.has;
  const _SetAdd = Set.prototype.add;
  const _SetDelete = Set.prototype.delete;
  const _WeakSet = WeakSet;
  const _WeakSetHas = WeakSet.prototype.has;
  const _WeakSetAdd = WeakSet.prototype.add;
  const _Map = Map;
  const _MapHas = Map.prototype.has;
  const _MapGet = Map.prototype.get;
  const _MapSet = Map.prototype.set;
  const _StringStartsWith = String.prototype.startsWith;
  const _StringSlice = String.prototype.slice;
  const _StringIndexOf = String.prototype.indexOf;
  const _StringCharCodeAt = String.prototype.charCodeAt;
  const _StringTrim = String.prototype.trim;
  const _StringToLowerCase = String.prototype.toLowerCase;
  const JS_MIME_TYPES = _ObjectCreate(null) as Record<string, true>;
  for (const m of [
    "application/ecmascript",
    "application/javascript",
    "application/x-ecmascript",
    "application/x-javascript",
    "text/ecmascript",
    "text/javascript",
    "text/javascript1.0",
    "text/javascript1.1",
    "text/javascript1.2",
    "text/javascript1.3",
    "text/javascript1.4",
    "text/javascript1.5",
    "text/jscript",
    "text/livescript",
    "text/x-ecmascript",
    "text/x-javascript",
  ]) {
    JS_MIME_TYPES[m] = true;
  }
  const isJavaScriptMimeType = (contentType: string | null): boolean => {
    if (typeof contentType !== "string") return false;
    const semi = _ReflectApply(_StringIndexOf, contentType, [";"]);
    const rawEssence = semi >= 0 ? _ReflectApply(_StringSlice, contentType, [0, semi]) : contentType;
    const essence = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, rawEssence, []), []);
    return Boolean(JS_MIME_TYPES[essence]);
  };
  const _URL = typeof URL === "function" ? URL : null;
  const _URLHrefGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "href")?.get : undefined;
  const _URLProtocolGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "protocol")?.get : undefined;
  const _URLOriginGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "origin")?.get : undefined;
  const _URLPathnameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "pathname")?.get : undefined;
  const _URLUsernameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "username")?.get : undefined;
  const _URLPasswordGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "password")?.get : undefined;
  const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : null;
  const _Blob = typeof Blob === "function" ? Blob : null;
  const _TextDecoder = typeof TextDecoder === "function" ? TextDecoder : null;
  const _TextDecoderDecode = _TextDecoder ? _ObjectGetOwnPropertyDescriptor(_TextDecoder.prototype, "decode")?.value : undefined;
  const _createObjectURL =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL.bind(URL) : null;
  const _revokeObjectURL =
    typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
  const _ResponseOkGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "ok")?.get : undefined;
  const _ResponseStatusGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "status")?.get : undefined;
  const _ResponseHeadersGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "headers")?.get : undefined;
  const _ResponseBodyGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "body")?.get : undefined;
  const _ResponseArrayBuffer =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "arrayBuffer")?.value : undefined;
  const _HeadersGet =
    typeof Headers !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Headers.prototype, "get")?.value : undefined;
  const _ReadableStreamGetReader =
    typeof ReadableStream !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ReadableStream.prototype, "getReader")?.value : undefined;
  const _ReaderRead =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "read")?.value
      : undefined;
  const _ReaderCancel =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "cancel")?.value
      : undefined;
  const _ReaderReleaseLock =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "releaseLock")?.value
      : undefined;
  const _abByteLengthGet =
    typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
  const _u8ByteLengthGet =
    typeof Uint8Array !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), "byteLength")?.get
      : undefined;

  const origAdd = addDesc.value as (url: string, options?: WorkletOptions) => Promise<void>;
  const label = opts.label ?? "this sandboxed frame";
  const preludeSource =
    opts.prelude ??
    '(()=>{const d=Object.defineProperty;for(const k of ["WebAssembly","SharedArrayBuffer"]){try{d(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}})();';
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxModules = opts.maxModules ?? 256;
  const maxConcurrent = opts.maxConcurrent ?? 16;
  const allowedSameOriginPrefix =
    typeof opts.allowedSameOriginPrefix === "string" && opts.allowedSameOriginPrefix.length > 0
      ? opts.allowedSameOriginPrefix
      : undefined;
  let asyncEpoch = opts.asyncEpoch;
  const isTrustedWorkletOpt = opts.isTrustedWorklet;
  const trustedWorklets = new _WeakSet<object>();
  const isTrustedWorklet = (w: unknown): boolean => {
    if (isTrustedWorkletOpt) {
      try {
        if (isTrustedWorkletOpt(w)) return true;
      } catch {
        /* ignore */
      }
    }
    return Boolean(w && typeof w === "object" && _ReflectApply(_WeakSetHas, trustedWorklets, [w]));
  };
  const isEpochCurrent = (ownerEpoch: number): boolean =>
    !asyncEpoch || (asyncEpoch.getEpoch() === ownerEpoch && (asyncEpoch.isActive ? asyncEpoch.isActive() : true));
  let beforeAddModuleCb = typeof opts.beforeAddModule === "function" ? opts.beforeAddModule : undefined;
  const makeController = (): WorkletGuardController => {
    const ctrl = _ObjectCreate(null) as WorkletGuardController;
    ctrl.markTrustedWorklet = (worklet: unknown) => {
      if (worklet && typeof worklet === "object") {
        _ReflectApply(_WeakSetAdd, trustedWorklets, [worklet]);
      }
    };
    ctrl.setAsyncEpoch = (nextEpoch) => {
      asyncEpoch = nextEpoch;
    };
    ctrl.setBeforeAddModule = (fn) => {
      beforeAddModuleCb = typeof fn === "function" ? fn : undefined;
    };
    return ctrl;
  };
  if (typeof opts.claimControlGlobal === "string" && opts.claimControlGlobal.length > 0) {
    const claimKey = opts.claimControlGlobal;
    let claimed = false;
    const claimController = (): WorkletGuardController | null => {
      if (claimed) return null;
      claimed = true;
      try {
        _ReflectDeleteProperty(globalThis, claimKey);
      } catch {
        /* ignore */
      }
      return makeController();
    };
    try {
      _ObjectDefineProperty(globalThis, claimKey, {
        value: claimController,
        writable: false,
        configurable: true,
        enumerable: false,
      });
    } catch {
      /* ignore */
    }
  }

  const analyzeModule = createAnalyzer();
  const pageHref = typeof location !== "undefined" && typeof location.href === "string" ? location.href : "";
  const pageOrigin = typeof location !== "undefined" && typeof location.origin === "string" ? location.origin : "";

  const _jsBlobOpts = _ObjectDefineProperty(_ObjectCreate(null), "type", {
    value: "text/javascript",
    enumerable: true,
    configurable: false,
    writable: false,
  }) as BlobPropertyBag;
  const _streamDecodeOpts = _ObjectDefineProperty(_ObjectCreate(null), "stream", {
    value: true,
    enumerable: true,
    configurable: false,
    writable: false,
  }) as TextDecodeOptions;

  const safeBlobSequence = (items: Record<number, BlobPart>, count: number): BlobPart[] => {
    const seq = _ObjectCreate(null) as Record<PropertyKey, unknown>;
    seq[_SymbolIterator] = function () {
      let idx = 0;
      const iter = _ObjectCreate(null) as { next: () => { value: BlobPart | undefined; done: boolean } };
      iter.next = () => {
        const res = _ObjectCreate(null) as { value: BlobPart | undefined; done: boolean };
        if (idx < count) {
          res.value = items[idx++];
          res.done = false;
        } else {
          res.value = undefined;
          res.done = true;
        }
        return res;
      };
      return iter;
    };
    return seq as unknown as BlobPart[];
  };

  type ParsedWorkletUrl = { href: string; protocol: string; origin: string; pathname: string; username: string; password: string };
  const inspectUrl = (u: URL): ParsedWorkletUrl => {
    const out = _ObjectCreate(null) as ParsedWorkletUrl;
    out.href = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, u, [])) : u.href;
    out.protocol = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, u, [])) : u.protocol;
    out.origin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, u, [])) : u.origin;
    out.pathname = _URLPathnameGet ? _String(_ReflectApply(_URLPathnameGet, u, [])) : u.pathname;
    out.username = _URLUsernameGet ? _String(_ReflectApply(_URLUsernameGet, u, [])) : u.username;
    out.password = _URLPasswordGet ? _String(_ReflectApply(_URLPasswordGet, u, [])) : u.password;
    return out;
  };

  const isAllowedUrl = (info: ParsedWorkletUrl): boolean => {
    if (info.protocol === "data:") return true;
    if (info.protocol === "blob:") {
      return pageOrigin === "" || info.origin === pageOrigin;
    }
    return (
      (info.protocol === "http:" || info.protocol === "https:") &&
      !info.username &&
      !info.password &&
      pageOrigin !== "" &&
      pageOrigin !== "null" &&
      info.origin === pageOrigin &&
      (!allowedSameOriginPrefix || (_ReflectApply(_StringStartsWith, info.pathname, [allowedSameOriginPrefix]) as boolean))
    );
  };

  const resolveDependencyUrl = (spec: string, base: ParsedWorkletUrl): ParsedWorkletUrl => {
    if (!_URL) throw new _Error(`Worklet loading is unavailable in ${label}.`);
    const isRelative =
      _ReflectApply(_StringStartsWith, spec, ["./"]) ||
      _ReflectApply(_StringStartsWith, spec, ["../"]) ||
      _ReflectApply(_StringStartsWith, spec, ["/"]);
    let dep: URL;
    if (isRelative) {
      if (base.protocol !== "http:" && base.protocol !== "https:") {
        throw new _Error(`Relative worklet import "${spec}" is not valid for ${base.protocol} modules in ${label}.`);
      }
      try {
        dep = new _URL(spec, base.href);
      } catch {
        throw new _Error(`Invalid relative worklet import "${spec}" in ${label}.`);
      }
    } else {
      try {
        dep = new _URL(spec);
      } catch {
        throw new _Error(`Unsupported bare worklet import specifier "${spec}" in ${label}.`);
      }
    }
    const info = inspectUrl(dep);
    if (info.protocol === "data:") {
      throw new _Error(`data: worklet module dependencies are blocked in ${label}.`);
    }
    if (!isAllowedUrl(info)) {
      throw new _Error(`Worklet module dependency origin/scheme is blocked in ${label}.`);
    }
    return info;
  };

  type GraphDep = { depHref: string; start: number; end: number };
  type GraphNode = {
    href: string;
    sourceText: string;
    deps: Record<number, GraphDep>;
    depCount: number;
    importMetas: WorkletSourceSpan[];
  };

  let loadedWorklets = 0;
  let activeWorkletLoads = 0;

  const runGuardedAddModule = function (
    this: unknown,
    url: unknown,
    options: WorkletOptions | undefined,
    ownerEpoch: number,
    trusted: boolean,
  ): Promise<void> {
    // Use an explicit primordial `_Promise` + `safePromiseThen` state machine instead of
    // `async`/`await` so mutating `Promise.prototype.constructor` or `Promise.prototype.then`
    // cannot short-circuit `addPromise` settlement, prematurely decrement `activeWorkletLoads`,
    // or revoke internal blob URLs while Chromium's native worklet load is still in flight.
    const self = this;
    return new _Promise<void>((resolve, reject) => {
      for (let i = 0; i < blockedCssWorklets.length; i++) {
        if (self === blockedCssWorklets[i]) {
          reject(new _Error(`Non-AudioWorklet loading is disabled in ${label}.`));
          return;
        }
      }
      if (audioWorkletProto) {
        if (!self || typeof self !== "object" || !(_ReflectApply(_ObjectIsPrototypeOf, audioWorkletProto, [self]) as boolean)) {
          reject(new _Error(`Non-AudioWorklet loading is disabled in ${label}.`));
          return;
        }
        if (audioWorkletPortGet) {
          try {
            _ReflectApply(audioWorkletPortGet, self, []);
          } catch {
            reject(new _Error(`Non-AudioWorklet loading is disabled in ${label}.`));
            return;
          }
        }
      }
      const urlStr = _String(url);
      if (!_URL || !_fetch || !_Blob || !_TextDecoder || !_TextDecoderDecode || !_createObjectURL || !_revokeObjectURL) {
        reject(new _Error(`Worklet loading is unavailable in ${label}.`));
        return;
      }
      let parsedEntry: URL;
      try {
        parsedEntry = pageHref ? new _URL(urlStr, pageHref) : new _URL(urlStr);
      } catch {
        reject(new _Error(`Invalid worklet module URL in ${label}.`));
        return;
      }
      const entry = inspectUrl(parsedEntry);
      if (!isAllowedUrl(entry)) {
        reject(new _Error(`Worklet module origin/scheme is blocked in ${label}.`));
        return;
      }
      // Validate & capture WorkletOptions.credentials once so source fetches match native behavior.
      // For untrusted worklets, block `"include"` and force `"omit"` so untrusted code cannot
      // attach ambient cookies to same-origin worklet probes.
      const fetchOpts = _ObjectCreate(null) as RequestInit;
      _ObjectDefineProperty(fetchOpts, "redirect", { value: "error", enumerable: true });
      let effectiveCreds: RequestCredentials | undefined = trusted ? undefined : "omit";
      let forwardOptions: WorkletOptions | undefined = undefined;
      if (options !== undefined && options !== null) {
        const rawCreds = (options as WorkletOptions).credentials;
        if (rawCreds !== undefined) {
          const credsStr = _String(rawCreds);
          if (credsStr !== "omit" && credsStr !== "same-origin" && credsStr !== "include") {
            reject(new _TypeError(`Invalid WorkletOptions.credentials "${credsStr}" in ${label}.`));
            return;
          }
          if (!trusted && credsStr === "include") {
            reject(new _TypeError(`WorkletOptions.credentials "include" is disabled in ${label}.`));
            return;
          }
          effectiveCreds = trusted ? credsStr : "omit";
          forwardOptions = _ObjectCreate(null) as WorkletOptions;
          _ObjectDefineProperty(forwardOptions, "credentials", { value: effectiveCreds, enumerable: true });
        }
      }
      if (effectiveCreds !== undefined) {
        _ObjectDefineProperty(fetchOpts, "credentials", { value: effectiveCreds, enumerable: true });
      }
      if (!trusted && beforeAddModuleCb) {
        try {
          beforeAddModuleCb(self);
        } catch (err) {
          reject(err);
          return;
        }
      }
      if (activeWorkletLoads >= maxConcurrent) {
        reject(new _Error(`Too many concurrent worklet loads in ${label}.`));
        return;
      }
      if (!trusted && loadedWorklets >= maxModules) {
        reject(new _Error(`Worklet module limit (${maxModules}) exceeded in ${label}.`));
        return;
      }

      activeWorkletLoads++;
      let reservedModules = 0;
      let trustedGraphModules = 0;
      let committed = false;
      let cleanedUp = false;
      const createdBlobUrls: Record<number, string> = _ObjectCreate(null);
      let createdBlobCount = 0;
      const cleanup = (): void => {
        if (cleanedUp) return;
        cleanedUp = true;
        activeWorkletLoads--;
        if (!committed && !trusted) {
          loadedWorklets -= reservedModules;
        }
        for (let i = 0; i < createdBlobCount; i++) {
          _revokeObjectURL(createdBlobUrls[i]);
        }
      };
      const fail = (err: unknown): void => {
        cleanup();
        reject(err);
      };
      const succeed = (): void => {
        cleanup();
        resolve(undefined);
      };
      const makeJsBlobUrl = (src: string): string => {
        const parts = _ObjectCreate(null) as Record<number, BlobPart>;
        parts[0] = src;
        const u = _createObjectURL(new _Blob(safeBlobSequence(parts, 1), _jsBlobOpts));
        createdBlobUrls[createdBlobCount++] = u;
        return u;
      };

      // Single-fetch walk over the entire transitive static ES module graph.
      const nodes = new _Map<string, GraphNode>();
      const queue: Record<number, ParsedWorkletUrl> = _ObjectCreate(null);
      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = entry;
      let totalBytes = 0;

      const finishGraph = (): void => {
        try {
          // Materialize the validated DAG in post-order (dependencies before importers) so native
          // execution runs the exact fetched & validated bytes with zero second network fetch (no TOCTOU),
          // while preserving relative dependency links, diamond singletons, and exact `import.meta.url`.
          const blobUrls = new _Map<string, string>();
          const visiting = new _Set<string>();

          const materialize = (href: string): string => {
            const existing = _ReflectApply(_MapGet, blobUrls, [href]) as string | undefined;
            if (existing !== undefined) return existing;
            if (_ReflectApply(_SetHas, visiting, [href])) {
              throw new _Error(`Cyclic worklet module imports are not supported in ${label}.`);
            }
            _ReflectApply(_SetAdd, visiting, [href]);
            const node = _ReflectApply(_MapGet, nodes, [href]) as GraphNode;
            for (let d = 0; d < node.depCount; d++) {
              materialize(node.deps[d].depHref);
            }

            // Merge the two already-sorted, non-overlapping edit lists (`deps` and `importMetas`) in O(n).
            // Hoist `import.meta` into a single frozen null-prototype constant per module so a large
            // `data:` entry URL repeating `import.meta;` cannot amplify quadratically into a multi-GiB string.
            const src = node.sourceText;
            let metaIdent = "";
            let metaDecl = "";
            if (node.importMetas.length > 0) {
              const baseIdent = "__omnisynthImportMeta";
              const baseLen = baseIdent.length;
              let baseUsed = false;
              const rawSuffixes: Record<number, string> = _ObjectCreate(null);
              let rawSuffixCount = 0;
              let scanPos = 0;
              while (scanPos < src.length) {
                const found = _ReflectApply(_StringIndexOf, src, [baseIdent, scanPos]) as number;
                if (found < 0) break;
                baseUsed = true;
                const afterBase = found + baseLen;
                if (afterBase < src.length && (_ReflectApply(_StringCharCodeAt, src, [afterBase]) as number) === 95 /* _ */) {
                  let endIdx = afterBase + 1;
                  while (endIdx < src.length) {
                    const dc = _ReflectApply(_StringCharCodeAt, src, [endIdx]) as number;
                    if (dc >= 48 && dc <= 57) endIdx++;
                    else break;
                  }
                  if (endIdx > afterBase + 1) {
                    rawSuffixes[rawSuffixCount++] = _ReflectApply(_StringSlice, src, [afterBase + 1, endIdx]) as string;
                  }
                }
                scanPos = afterBase;
              }
              let candidate = baseIdent;
              if (baseUsed) {
                const k = rawSuffixCount;
                let digits = 1;
                let startNum = 1;
                while (9 * startNum <= k) {
                  digits++;
                  startNum *= 10;
                }
                const blocked = new _Set<string>();
                for (let si = 0; si < k; si++) {
                  const s = rawSuffixes[si];
                  if (s.length >= digits) {
                    _ReflectApply(_SetAdd, blocked, [_ReflectApply(_StringSlice, s, [0, digits]) as string]);
                  }
                }
                let suffix = startNum;
                while (_ReflectApply(_SetHas, blocked, [_String(suffix)])) suffix++;
                candidate = `${baseIdent}_${suffix}`;
              }
              metaIdent = candidate;
              metaDecl = `const ${metaIdent}=Object.freeze({__proto__:null,url:${_JSONStringify(node.href)}});\n`;
            }
            const maxRewrittenChars = maxBytes * 2;
            let di = 0;
            let mi = 0;
            let pos = 0;
            let rewritten = "";
            if (metaDecl) {
              // Preserve any leading shebang (`#!...`) on line 1 before hoisting the binding.
              // Match ECMA-262 §12.5 HashbangComment across all four LineTerminator characters
              // (\n, \r, \u2028, \u2029) so U+2028/U+2029 never skip over static imports or import.meta.
              if (src.length >= 2 && src[0] === "#" && src[1] === "!") {
                let nl = _ReflectApply(_StringIndexOf, src, ["\n"]) as number;
                const cr = _ReflectApply(_StringIndexOf, src, ["\r"]) as number;
                if (cr >= 0 && (nl < 0 || cr < nl)) nl = cr;
                const ls = _ReflectApply(_StringIndexOf, src, ["\u2028"]) as number;
                if (ls >= 0 && (nl < 0 || ls < nl)) nl = ls;
                const ps = _ReflectApply(_StringIndexOf, src, ["\u2029"]) as number;
                if (ps >= 0 && (nl < 0 || ps < nl)) nl = ps;
                const lineEnd =
                  nl >= 0 ? (src[nl] === "\r" && src[nl + 1] === "\n" ? nl + 2 : nl + 1) : src.length;
                rewritten = (_ReflectApply(_StringSlice, src, [0, lineEnd]) as string) + (nl >= 0 ? "" : "\n") + metaDecl;
                pos = lineEnd;
              } else {
                rewritten = metaDecl;
              }
              if (rewritten.length > maxRewrittenChars) {
                throw new _Error(`Rewritten worklet module exceeds maximum size (${maxRewrittenChars} chars) in ${label}.`);
              }
            }
            while (di < node.depCount || mi < node.importMetas.length) {
              const useDep =
                di < node.depCount &&
                (mi >= node.importMetas.length || node.deps[di].start < node.importMetas[mi].start);
              if (useDep) {
                const dep = node.deps[di++];
                if (dep.start < pos) {
                  throw new _Error(`Invalid worklet module rewrite offset in ${label}.`);
                }
                const depBlob = _ReflectApply(_MapGet, blobUrls, [dep.depHref]) as string;
                rewritten += _ReflectApply(_StringSlice, src, [pos, dep.start]) + _JSONStringify(depBlob);
                pos = dep.end;
              } else {
                const meta = node.importMetas[mi++];
                if (meta.start < pos) {
                  throw new _Error(`Invalid worklet module rewrite offset in ${label}.`);
                }
                rewritten += _ReflectApply(_StringSlice, src, [pos, meta.start]) + metaIdent;
                pos = meta.end;
              }
              if (rewritten.length > maxRewrittenChars) {
                throw new _Error(`Rewritten worklet module exceeds maximum size (${maxRewrittenChars} chars) in ${label}.`);
              }
            }
            rewritten += _ReflectApply(_StringSlice, src, [pos, src.length]);
            if (rewritten.length > maxRewrittenChars) {
              throw new _Error(`Rewritten worklet module exceeds maximum size (${maxRewrittenChars} chars) in ${label}.`);
            }

            const blobUrl = makeJsBlobUrl(rewritten);
            _ReflectApply(_SetDelete, visiting, [href]);
            _ReflectApply(_MapSet, blobUrls, [href, blobUrl]);
            return blobUrl;
          };

          const entryBlobUrl = materialize(entry.href);
          const preludeUrl = makeJsBlobUrl(preludeSource);
          const shimUrl = makeJsBlobUrl(`import ${_JSONStringify(preludeUrl)};\nimport ${_JSONStringify(entryBlobUrl)};\n`);

          if (!trusted && !isEpochCurrent(ownerEpoch)) {
            succeed();
            return;
          }

          // Commit `reservedModules` as soon as native `addModule()` is invoked: once Chromium begins
          // evaluating the shim/graph, dependencies or top-level code may already have registered
          // processors or retained worklet memory even if the module later throws and rejects, and
          // hostile Promise.prototype interception cannot roll the counter back. Pre-invocation
          // failures (fetch/size/MIME/analysis errors) still refund `reservedModules` in `cleanup()`.
          const addPromise = (forwardOptions === undefined
            ? _ReflectApply(origAdd, self, [shimUrl])
            : _ReflectApply(origAdd, self, [shimUrl, forwardOptions])) as Promise<void>;
          committed = true;
          safePromiseThen(
            addPromise,
            () => {
              succeed();
            },
            (err: unknown) => {
              fail(err);
            },
          );
        } catch (err) {
          fail(err);
        }
      };

      const finishNode = (cur: ParsedWorkletUrl, sourceText: string): void => {
        try {
          const analysis = analyzeModule(sourceText);
          const deps: Record<number, GraphDep> = _ObjectCreate(null);
          let depCount = 0;
          for (let d = 0; d < analysis.specifiers.length; d++) {
            const sp = analysis.specifiers[d];
            if (sp.hasAttributes) {
              throw new _Error(`Worklet import attributes are not supported in ${label}.`);
            }
            const depInfo = resolveDependencyUrl(sp.value, cur);
            const gd = _ObjectCreate(null) as GraphDep;
            gd.depHref = depInfo.href;
            gd.start = sp.start;
            gd.end = sp.end;
            deps[depCount++] = gd;
            if (!_ReflectApply(_MapHas, nodes, [depInfo.href])) {
              queue[qTail++] = depInfo;
            }
          }

          const node = _ObjectCreate(null) as GraphNode;
          node.href = cur.href;
          node.sourceText = sourceText;
          node.deps = deps;
          node.depCount = depCount;
          node.importMetas = analysis.importMetas;
          _ReflectApply(_MapSet, nodes, [cur.href, node]);
          processNextNode();
        } catch (err) {
          fail(err);
        }
      };

      const processNextNode = (): void => {
        try {
          let cur: ParsedWorkletUrl | undefined;
          while (qHead < qTail) {
            const candidate = queue[qHead++];
            if (!_ReflectApply(_MapHas, nodes, [candidate.href])) {
              cur = candidate;
              break;
            }
          }
          if (!cur) {
            finishGraph();
            return;
          }
          const activeNode = cur;

          if (trusted) {
            if (++trustedGraphModules > maxModules) {
              throw new _Error(`Worklet module limit (${maxModules}) exceeded in ${label}.`);
            }
          } else {
            if (loadedWorklets >= maxModules) {
              throw new _Error(`Worklet module limit (${maxModules}) exceeded in ${label}.`);
            }
            loadedWorklets++;
            reservedModules++;
          }

          const fetchPromise = _fetch(activeNode.href, fetchOpts);
          safePromiseThen(
            fetchPromise,
            (res: Response) => {
              try {
                const ok = _ResponseOkGet ? Boolean(_ReflectApply(_ResponseOkGet, res, [])) : res.ok;
                const status = _ResponseStatusGet ? _Number(_ReflectApply(_ResponseStatusGet, res, [])) : res.status;
                if (!ok) {
                  fail(
                    new _Error(
                      trusted
                        ? `Worklet fetch failed (HTTP ${status}) in ${label}.`
                        : `Worklet fetch failed in ${label}.`,
                    ),
                  );
                  return;
                }

                const hdrs = _ResponseHeadersGet ? (_ReflectApply(_ResponseHeadersGet, res, []) as Headers) : res.headers;
                const ctRaw = hdrs && _HeadersGet ? (_ReflectApply(_HeadersGet, hdrs, ["content-type"]) as string | null) : null;
                if (!isJavaScriptMimeType(ctRaw)) {
                  fail(
                    new _Error(
                      trusted
                        ? `Worklet module has non-JavaScript MIME type (${_String(ctRaw ?? "missing")}) in ${label}.`
                        : `Worklet module has non-JavaScript MIME type in ${label}.`,
                    ),
                  );
                  return;
                }
                const clRaw = hdrs && _HeadersGet ? _ReflectApply(_HeadersGet, hdrs, ["content-length"]) : null;
                const declaredLen = clRaw != null ? _Number(clRaw) : NaN;
                if (_isFinite(declaredLen) && totalBytes + declaredLen > maxBytes) {
                  fail(new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`));
                  return;
                }

                const decoder = new _TextDecoder("utf-8");
                let sourceText = "";
                const body = _ResponseBodyGet ? (_ReflectApply(_ResponseBodyGet, res, []) as ReadableStream<Uint8Array> | null) : res.body;
                if (body && _ReadableStreamGetReader && _ReaderRead) {
                  const reader = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
                  const releaseReader = (): void => {
                    try {
                      if (_ReaderReleaseLock) _ReflectApply(_ReaderReleaseLock, reader, []);
                    } catch {
                      /* ignore */
                    }
                  };
                  const readNextChunk = (): void => {
                    let readPromise: Promise<{ done: boolean; value?: Uint8Array }>;
                    try {
                      readPromise = _ReflectApply(_ReaderRead, reader, []) as Promise<{ done: boolean; value?: Uint8Array }>;
                    } catch (err) {
                      releaseReader();
                      fail(err);
                      return;
                    }
                    safePromiseThen(
                      readPromise,
                      (step: { done: boolean; value?: Uint8Array }) => {
                        try {
                          if (step.done) {
                            sourceText += _String(_ReflectApply(_TextDecoderDecode, decoder, []));
                            releaseReader();
                            finishNode(activeNode, sourceText);
                            return;
                          }
                          const val = step.value;
                          const len = val && _u8ByteLengthGet ? _Number(_ReflectApply(_u8ByteLengthGet, val, [])) : (val?.byteLength ?? 0);
                          totalBytes += len;
                          if (totalBytes > maxBytes) {
                            const sizeErr = new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`);
                            if (_ReaderCancel) {
                              try {
                                const cancelPromise = _ReflectApply(_ReaderCancel, reader, []) as Promise<void>;
                                safePromiseThen(
                                  cancelPromise,
                                  () => {
                                    releaseReader();
                                    fail(sizeErr);
                                  },
                                  () => {
                                    releaseReader();
                                    fail(sizeErr);
                                  },
                                );
                                return;
                              } catch {
                                /* fall through */
                              }
                            }
                            releaseReader();
                            fail(sizeErr);
                            return;
                          }
                          if (val) {
                            sourceText += _String(_ReflectApply(_TextDecoderDecode, decoder, [val, _streamDecodeOpts]));
                          }
                          readNextChunk();
                        } catch (err) {
                          releaseReader();
                          fail(err);
                        }
                      },
                      (err: unknown) => {
                        releaseReader();
                        fail(err);
                      },
                    );
                  };
                  readNextChunk();
                } else if (_ResponseArrayBuffer) {
                  const abPromise = _ReflectApply(_ResponseArrayBuffer, res, []) as Promise<ArrayBuffer>;
                  safePromiseThen(
                    abPromise,
                    (ab: ArrayBuffer) => {
                      try {
                        const len = _abByteLengthGet ? _Number(_ReflectApply(_abByteLengthGet, ab, [])) : ab.byteLength;
                        totalBytes += len;
                        if (totalBytes > maxBytes) {
                          fail(new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`));
                          return;
                        }
                        sourceText = _String(_ReflectApply(_TextDecoderDecode, decoder, [ab]));
                        finishNode(activeNode, sourceText);
                      } catch (err) {
                        fail(err);
                      }
                    },
                    fail,
                  );
                } else {
                  finishNode(activeNode, sourceText);
                }
              } catch (err) {
                fail(err);
              }
            },
            fail,
          );
        } catch (err) {
          fail(err);
        }
      };

      processNextNode();
    });
  };

  const guardedAddModule = function (this: unknown, url: unknown, options?: WorkletOptions): Promise<void> {
    const trusted = isTrustedWorklet(this);
    if (!trusted && asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
      return new _Promise<void>(() => {});
    }
    const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
    const p = _ReflectApply(runGuardedAddModule, this, [url, options, ownerEpoch, trusted]) as Promise<void>;
    if (trusted || !asyncEpoch) return p;
    return new _Promise<void>((resolve, reject) => {
      safePromiseThen(
        p,
        (val: void) => {
          if (!isEpochCurrent(ownerEpoch)) return;
          resolve(val);
        },
        (err: unknown) => {
          if (!isEpochCurrent(ownerEpoch)) return;
          reject(err);
        },
      );
    });
  };

  const lockAdd = (target: object | undefined) => {
    if (!target) return;
    const d = _ObjectGetOwnPropertyDescriptor(target, "addModule");
    if (d && d.configurable === false) return;
    _ObjectDefineProperty(target, "addModule", {
      configurable: false,
      writable: false,
      enumerable: d?.enumerable ?? true,
      value: guardedAddModule,
    });
  };
  lockAdd(workletProto);
  lockAdd(audioWorkletProto);
  return makeController();
}

const _wgString = String;
const _wgError = Error;
const _wgProxy = Proxy;
const _wgReflectApply = Reflect.apply;
const _wgReflectConstruct = Reflect.construct;
const _wgObjectDefineProperty = Object.defineProperty;
const _wgObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _wgObjectGetPrototypeOf = Object.getPrototypeOf;
const _wgObjectSetPrototypeOf = Object.setPrototypeOf;
const _wgStringIndexOf = String.prototype.indexOf;

/**
 * Reject dynamic `import(...)` / `import.*` expressions (and any static import/re-export
 * syntax) in untrusted script code evaluated inside reused sandbox frames (`hydra/main.ts`,
 * `strudel/main.ts`, `cli/render-page/main.ts`, and wrapped `eval`/`Function` constructors).
 * Dynamic `import()` returns a native macrotask Promise outside timer/fetch/listener epoch
 * guards and would otherwise allow unkillable cross-epoch execution loops.
 */
export function assertNoDynamicImport(source: string, label = "sandbox"): void {
  if (typeof source !== "string") return;
  // Fast path: ECMAScript forbids Unicode escapes in keywords, so any valid `import(...)`
  // or `import.*` expression must contain the literal ASCII substring `"import"`.
  if ((_wgReflectApply(_wgStringIndexOf, source, ["import"]) as number) === -1) return;
  // Annex B HTML comments (`<!--` / `-->`) are valid single-line comments in sloppy-mode
  // scripts and could hide string/template delimiters from an ES module lexer; fail closed
  // whenever they co-occur with `"import"`.
  if (
    (_wgReflectApply(_wgStringIndexOf, source, ["<!--"]) as number) !== -1 ||
    (_wgReflectApply(_wgStringIndexOf, source, ["-->"]) as number) !== -1
  ) {
    throw new _wgError(`Dynamic import() is disabled in ${label}.`);
  }
  let res: WorkletModuleAnalysis;
  try {
    res = defaultAnalyzer(source);
  } catch (err) {
    const msg = err instanceof _wgError ? err.message : _wgString(err);
    if (
      (_wgReflectApply(_wgStringIndexOf, msg, ["Dynamic import()"]) as number) !== -1 ||
      (_wgReflectApply(_wgStringIndexOf, msg, ["Unsupported import meta property"]) as number) !== -1
    ) {
      throw new _wgError(`Dynamic import() is disabled in ${label}.`);
    }
    throw new _wgError(`Dynamic import() validation failed in ${label}: ${msg}`);
  }
  if (res.specifiers.length > 0 || res.importMetas.length > 0) {
    throw new _wgError(`Dynamic import() is disabled in ${label}.`);
  }
}

export interface InstallDynamicImportGuardOptions {
  target?: Record<string, unknown>;
  label?: string;
}

/**
 * Wrap `eval`, `Function`, `AsyncFunction`, `GeneratorFunction`, and `AsyncGeneratorFunction`
 * on `target` (and their respective `.prototype.constructor` properties) so untrusted code
 * cannot synthesize a dynamic `import(...)` call via direct/indirect `eval` or any Function
 * constructor variant. Call BEFORE `lockSandboxBuiltins()`.
 */
export function installDynamicImportGuard(opts: InstallDynamicImportGuardOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const label = opts.label ?? "sandbox";

  const origEval = target.eval;
  if (typeof origEval === "function") {
    const evalDesc = _wgObjectGetOwnPropertyDescriptor(target, "eval");
    if (!evalDesc || evalDesc.configurable !== false) {
      const guardedEval = function guardedEval(this: unknown, code: unknown): unknown {
        if (typeof code !== "string") return code;
        assertNoDynamicImport(code, label);
        return _wgReflectApply(origEval as (s: string) => unknown, undefined, [code]);
      };
      _wgObjectDefineProperty(target, "eval", {
        value: guardedEval,
        writable: false,
        configurable: false,
        enumerable: evalDesc?.enumerable ?? false,
      });
    }
  }

  const wrapFunctionCtor = (
    nativeCtor: unknown,
    proto: object | null,
    headerPrefix: string,
    installGlobalKey?: string,
  ): ((...args: string[]) => unknown) | null => {
    if (typeof nativeCtor !== "function") return null;
    const validateAndCoerceArgs = (argArray: ArrayLike<unknown>): string[] => {
      const coerced: string[] = [];
      const len = argArray.length;
      for (let i = 0; i < len; i++) {
        _wgObjectDefineProperty(coerced, i, {
          value: _wgString(argArray[i]),
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
      if (len > 0) {
        const body = coerced[len - 1];
        if (len > 1) {
          let params = coerced[0];
          for (let i = 1; i < len - 1; i++) params += "," + coerced[i];
          assertNoDynamicImport(`${headerPrefix}(${params}\n){}`, label);
        }
        assertNoDynamicImport(`${headerPrefix}(){\n${body}\n}`, label);
      }
      return coerced;
    };

    const GuardedCtor: (...args: string[]) => unknown = new _wgProxy(nativeCtor as (...args: string[]) => unknown, {
      apply(ctorTarget, thisArg, argArray) {
        const coerced = validateAndCoerceArgs(argArray);
        return _wgReflectApply(ctorTarget, thisArg, coerced);
      },
      construct(ctorTarget, argArray, newTarget): object {
        const coerced = validateAndCoerceArgs(argArray);
        const nt: Function = newTarget === GuardedCtor ? ctorTarget : newTarget;
        return _wgReflectConstruct(ctorTarget, coerced, nt) as object;
      },
    });

    if (proto) {
      const ctorDesc = _wgObjectGetOwnPropertyDescriptor(proto, "constructor");
      if (!ctorDesc || ctorDesc.configurable !== false) {
        _wgObjectDefineProperty(proto, "constructor", {
          value: GuardedCtor,
          writable: true,
          configurable: true,
          enumerable: ctorDesc?.enumerable ?? false,
        });
      }
    }
    if (installGlobalKey) {
      const gDesc = _wgObjectGetOwnPropertyDescriptor(target, installGlobalKey);
      if (!gDesc || gDesc.configurable !== false) {
        _wgObjectDefineProperty(target, installGlobalKey, {
          value: GuardedCtor,
          writable: false,
          configurable: false,
          enumerable: gDesc?.enumerable ?? false,
        });
      }
    }
    return GuardedCtor;
  };

  const nativeFn = target.Function;
  let guardedFunction: ((...args: string[]) => unknown) | null = null;
  if (typeof nativeFn === "function") {
    const fnProto = (nativeFn as { prototype?: object }).prototype ?? null;
    guardedFunction = wrapFunctionCtor(nativeFn, fnProto, "function", "Function");
  }

  // Wrap AsyncFunction, GeneratorFunction, and AsyncGeneratorFunction constructors.
  // Reparent each derived constructor's `[[Prototype]]` from the raw `%Function%` intrinsic
  // to `guardedFunction` before `lockSandboxBuiltins()` seals them so
  // `Object.getPrototypeOf((async () => {}).constructor)` cannot recover the unwrapped native Function.
  const wrapDerivedFnSample = (sample: unknown, headerPrefix: string): void => {
    if (typeof sample !== "function") return;
    const proto = _wgObjectGetPrototypeOf(sample) as (object & { constructor?: unknown }) | null;
    if (!proto || typeof proto.constructor !== "function") return;
    const nativeDerivedCtor = proto.constructor;
    if (guardedFunction && typeof nativeFn === "function" && _wgObjectGetPrototypeOf(nativeDerivedCtor) === nativeFn) {
      _wgObjectSetPrototypeOf(nativeDerivedCtor, guardedFunction);
      if (_wgObjectGetPrototypeOf(nativeDerivedCtor) !== guardedFunction) {
        throw new _wgError(`Failed to reparent ${headerPrefix} constructor prototype in ${label}.`);
      }
    }
    wrapFunctionCtor(nativeDerivedCtor, proto, headerPrefix);
  };
  if (target === (globalThis as Record<string, unknown>)) {
    wrapDerivedFnSample(async () => {}, "async function");
    wrapDerivedFnSample(function* () {}, "function*");
    wrapDerivedFnSample(async function* () {}, "async function*");
  } else if (typeof nativeFn === "function") {
    try {
      const samples = new (nativeFn as unknown as new (body: string) => () => [unknown, unknown, unknown])(
        "return [async () => {}, function* () {}, async function* () {}];",
      )();
      if (samples && typeof samples === "object") {
        wrapDerivedFnSample(samples[0], "async function");
        wrapDerivedFnSample(samples[1], "function*");
        wrapDerivedFnSample(samples[2], "async function*");
      }
    } catch {
      /* ignore non-constructible Function mock */
    }
  }
}
