import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {AmbientSummary} from './ambient-summary.mjs';

function atomicText(file, text) {
  if(fs.existsSync(file) && fs.readFileSync(file,'utf8')===text) return;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=`${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp,text,'utf8'); fs.renameSync(temp,file);
  if(fs.readFileSync(file,'utf8')!==text) throw new Error('转写文件读回失败，音频保留');
}

function saveSilenceReceipt(directory, day, name, duration) {
  if(!directory) throw new Error('未配置本地静音处理凭据目录，音频保留');
  fs.mkdirSync(directory,{recursive:true});
  const receipt=path.join(directory,`${day}.jsonl`);
  const bytes=Buffer.from(JSON.stringify({source:name,durationSeconds:duration,result:'no-recognized-speech'})+'\n','utf8');
  const fd=fs.openSync(receipt,'a+');
  try {
    const offset=fs.fstatSync(fd).size;
    if(fs.writeSync(fd,bytes)!==bytes.length) throw new Error('静音处理凭据未完整写入');
    fs.fsyncSync(fd);
    const readback=Buffer.alloc(bytes.length);
    if(fs.readSync(fd,readback,0,bytes.length,offset)!==bytes.length || !readback.equals(bytes))
      throw new Error('静音处理凭据读回失败，音频保留');
  } finally {fs.closeSync(fd);}
  return receipt;
}

export function rebuildDailyTranscript(options, day) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('音频日期目录无效');
  const folder=path.join(options.outputDir,day);
  const records=fs.existsSync(folder) ? fs.readdirSync(folder).filter(x=>x.endsWith('.json')).sort()
    .map(x=>JSON.parse(fs.readFileSync(path.join(folder,x),'utf8'))) : [];
  const speech=records.map(item=>({...item,segments:item.segments.filter(s=>s.text.trim())}))
    .filter(item=>item.segments.length);
  const daily=path.join(options.outputDir,`${day}.txt`);
  if(!speech.length) {
    if(fs.existsSync(daily))fs.unlinkSync(daily);
    return null;
  }
  const lines=[`${day} 环境语音转写`,'本地自动识别，可能有错字、漏字；不代表人工确认。',''];
  for(const item of speech) {
    lines.push(`[${item.startedAt}] (${Math.round(item.durationSeconds)}秒)`);
    if(item.speakerScope)lines.push(`  说话人编号范围：${item.speakerScope}（自动区分，可能误分；跨范围不可对应）`);
    for(const s of item.segments)lines.push(`  +${s.start.toFixed(1)}s–${s.end.toFixed(1)}s  ${s.speaker?`[${s.speaker}${s.speakerUncertain?' 待确认':''}] `:''}${s.text}`);
    lines.push('');
  }
  atomicText(daily,lines.join('\n'));
  return daily;
}

export function saveTranscript(input, result, options) {
  if(result.ok!==true || !Number.isFinite(result.duration) || result.duration<=0 || !Array.isArray(result.segments))
    throw new Error('转写回执无效，音频保留');
  for(const segment of result.segments) {
    if(typeof segment.text!=='string'||!Number.isFinite(segment.start)||!Number.isFinite(segment.end)||segment.end<segment.start)
      throw new Error('转写片段无效，音频保留');
  }
  const day=path.basename(path.dirname(input));
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('音频日期目录无效');
  const name=path.basename(input).replace(/(?:\.capture\.wav|\.flac)$/i,'');
  const segments=result.segments.filter(segment=>segment.text.trim());
  if(!segments.length) {
    const receipt=saveSilenceReceipt(options.silenceReceiptDir,day,name,result.duration);
    return {receipt,daily:null,segments:0,skipped:true};
  }
  const receipt=path.join(options.outputDir,day,`${name}.json`);
  const record={version:1,date:day,startedAt:name.slice(0,8).replaceAll('-',':'),
    durationSeconds:result.duration,language:result.language || 'zh',
    ...(result.speakerScope?{speakerScope:result.speakerScope}:{}),
    segments,recognizedSpeech:true};
  atomicText(receipt,JSON.stringify(record,null,2)+'\n');
  const daily=rebuildDailyTranscript(options,day);
  return {receipt,daily,segments:record.segments.length};
}

export class AmbientTranscription {
  constructor(home, options) {
    this.home=home;this.options={...options,silenceReceiptDir:path.join(home,'state','ambient-silence')};
    this.child=null;this.pending=null;this.buffer='';
    this.summary=options.summary?.enabled ? new AmbientSummary(home,this.options) : null;
  }
  start() {
    if(this.child) return;
    const child=spawn(this.options.pythonPath,['-X','utf8','-u',path.join(this.home,'scripts','transcribe-ambient.py'),
      path.join(this.home,'ambient-audio.config.json')],{windowsHide:true,stdio:['pipe','pipe','ignore'],
      env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',OMP_NUM_THREADS:'2'}});
    this.child=child;this.buffer='';child.stdin.on('error',()=>{});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',text=>{
      this.buffer+=text;
      if(this.buffer.length>2*1024*1024) {this.fail(new Error('转写输出超限'));this.terminate();return;}
      let pos;
      while((pos=this.buffer.indexOf('\n'))>=0) {
        const line=this.buffer.slice(0,pos);this.buffer=this.buffer.slice(pos+1);
        let result;try{result=JSON.parse(line);}catch{continue;}
        if(result.ready) continue;
        if(this.pending && result.id===this.pending.id) {
          const job=this.pending;this.pending=null;clearTimeout(job.timeout);
          result.ok===true?job.resolve(result):job.reject(new Error(result.error||'转写失败'));
        }
      }
    });
    child.on('error',()=>{if(this.child===child)this.fail(new Error('本地转写程序启动失败，音频保留'));});
    child.on('close',()=>{if(this.child===child){this.child=null;this.fail(new Error('本地转写程序已退出，音频保留'));}});
  }
  fail(error) {if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timeout);p.reject(error);}}
  async transcribe(input) {
    if(this.pending) throw new Error('转写正在进行');
    this.start();
    const result=await new Promise((resolve,reject)=>{
      const id=crypto.randomUUID();
      const timeout=setTimeout(()=>{this.fail(new Error('本地转写超时，音频保留重试'));this.terminate();},900000);
      this.pending={id,timeout,resolve,reject};
      this.child.stdin.write(JSON.stringify({id,path:input})+'\n');
    });
    const saved=saveTranscript(input,result,this.options);
    if(!saved.skipped)this.summary?.schedule(saved.receipt);
    return saved;
  }
  terminate() {
    // Snapshot before stopping the venv wrapper; its interpreter may otherwise
    // become an orphan while CUDA is loading. Verify each PID again, leaf first.
    if(this.child && process.platform==='win32') {
      const script=`$ErrorActionPreference='Stop';
$all=@(Get-CimInstance Win32_Process);$root=$all|Where-Object {$_.ProcessId -eq [int]$env:PM_ASR_PID};
if($root -and $root.CommandLine -and $root.CommandLine.Contains($env:PM_ASR_SCRIPT)) {
 $tree=@($root);$front=@($root.ProcessId);
 while($front.Count) {$next=@($all|Where-Object {$_.ParentProcessId -in $front});$tree+= $next;$front=@($next|ForEach-Object {$_.ProcessId})}
 [array]::Reverse($tree);
 foreach($item in $tree) {$now=Get-CimInstance Win32_Process -Filter ('ProcessId='+$item.ProcessId);
  if($now -and $now.CreationDate -eq $item.CreationDate -and $now.CommandLine -eq $item.CommandLine) {Stop-Process -Id $now.ProcessId -Force -ErrorAction SilentlyContinue}}
}`;
      spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
        windowsHide:true,stdio:'ignore',timeout:15000,
        env:{...process.env,PM_ASR_PID:String(this.child.pid),PM_ASR_SCRIPT:path.join(this.home,'scripts','transcribe-ambient.py')}});
      this.child.kill();
    } else this.child?.kill();
    this.child=null;
  }
  async stop() {
    this.fail(new Error('转写暂停，音频保留'));let unloading;
    try{unloading=this.summary?.stop();}finally{this.terminate();}
    await unloading;
  }
}
