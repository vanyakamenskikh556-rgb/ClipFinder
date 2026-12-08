const bytes=(...values)=>Uint8Array.of(...values);
const zeros=count=>new Uint8Array(count);
const ascii=value=>new TextEncoder().encode(value);
const u16=value=>bytes(value>>8,value);
const u32=value=>bytes(value>>>24,value>>>16,value>>>8,value);
const join=(...arrays)=>{
  const data=new Uint8Array(arrays.reduce((length,array)=>length+array.length,0));
  let offset=0;
  for(const array of arrays){data.set(array,offset);offset+=array.length;}
  return data;
};
const box=(type,...fields)=>join(u32(8+fields.reduce((n,f)=>n+f.length,0)),ascii(type),...fields);
const fullBox=(type,flags,...fields)=>box(type,u32(flags),...fields);
const matrix=join(u32(0x00010000),zeros(12),u32(0x00010000),zeros(12),u32(0x40000000));
const audioRate=48000;
const noteFrequency=pitch=>196*2**(pitch/12);

function scheduleNote(context,output,pitch,time) {
  const tone=context.createOscillator(),gain=context.createGain();
  tone.frequency.value=noteFrequency(pitch);
  gain.gain.setValueAtTime(.0001,time);
  gain.gain.exponentialRampToValueAtTime(.07,time+.017);
  gain.gain.exponentialRampToValueAtTime(.0001,time+.18);
  tone.connect(gain);gain.connect(output);
  tone.start(time);tone.stop(time+.19);
}

function audioTrack(audio,offset,movieDuration) {
  const {config,packets,delay}=audio;
  const descriptor=(tag,...fields)=>join(bytes(tag,fields.reduce((length,field)=>length+field.length,0)),...fields);
  const decoder=descriptor(4,bytes(0x40,0x15),zeros(3),u32(96000),u32(96000),descriptor(5,config));
  const esds=fullBox('esds',0,descriptor(3,u16(2),bytes(0),decoder,descriptor(6,bytes(2))));
  const mp4a=box('mp4a',zeros(6),u16(1),zeros(8),u16(1),u16(16),zeros(4),u32(audioRate*65536),esds);
  const table=box('stbl',
    fullBox('stsd',0,u32(1),mp4a),
    fullBox('stts',0,u32(1),u32(packets.length),u32(1024)),
    fullBox('stsc',0,u32(1),u32(1),u32(packets.length),u32(1)),
    fullBox('stsz',0,u32(0),u32(packets.length),...packets.map(packet=>u32(packet.length))),
    fullBox('stco',0,u32(1),u32(offset)));
  const dref=fullBox('dref',0,u32(1),fullBox('url ',1));
  const minf=box('minf',fullBox('smhd',0,zeros(4)),box('dinf',dref),table);
  return box('trak',
    fullBox('tkhd',7,zeros(8),u32(2),zeros(4),u32(movieDuration),zeros(12),u16(256),zeros(2),matrix,zeros(8)),
    box('edts',fullBox('elst',0,u32(1),u32(movieDuration),u32(delay),u16(1),u16(0))),
    box('mdia',fullBox('mdhd',0,zeros(8),u32(audioRate),u32(packets.length*1024),u16(0x55c4),u16(0)),
      fullBox('hdlr',0,zeros(4),ascii('soun'),zeros(12),ascii('Bounce notes\0')),minf));
}

function makeMp4(config,samples,fps,width,height,audio) {
  const count=samples.length;
  const ftyp=box('ftyp',ascii('isom'),u32(512),ascii('isomiso2avc1mp41'));
  const access=samples.map((sample,index)=>sample.key?index+1:0).filter(Boolean);
  const sizes=samples.map(sample=>u32(sample.data.length));
  const mediaBytes=samples.reduce((size,sample)=>size+sample.data.length,0);
  const avc1=box('avc1',zeros(6),u16(1),zeros(16),u16(width),u16(height),
    u32(0x00480000),u32(0x00480000),zeros(4),u16(1),zeros(32),u16(24),u16(0xffff),box('avcC',config));
  const stbl=box('stbl',
    fullBox('stsd',0,u32(1),avc1),
    fullBox('stts',0,u32(1),u32(count),u32(1)),
    fullBox('stss',0,u32(access.length),...access.map(u32)),
    fullBox('stsc',0,u32(1),u32(1),u32(count),u32(1)),
    fullBox('stsz',0,u32(0),u32(count),...sizes),
    fullBox('stco',0,u32(1),u32(ftyp.length+8)));
  const dref=fullBox('dref',0,u32(1),fullBox('url ',1));
  const minf=box('minf',fullBox('vmhd',1,zeros(8)),box('dinf',dref),stbl);
  const mdia=box('mdia',
    fullBox('mdhd',0,zeros(8),u32(fps),u32(count),u16(0x55c4),u16(0)),
    fullBox('hdlr',0,zeros(4),ascii('vide'),zeros(12),ascii('Ball Escape Studio\0')),
    minf);
  const trak=box('trak',fullBox('tkhd',7,zeros(8),u32(1),zeros(4),u32(count),
    zeros(16),matrix,u32(width*65536),u32(height*65536)),mdia);
  const tracks=audio?[trak,audioTrack(audio,ftyp.length+8+mediaBytes,count)]:[trak];
  const movie=box('moov',fullBox('mvhd',0,zeros(8),u32(fps),u32(count),u32(65536),
    u16(256),zeros(10),matrix,zeros(24),u32(audio?3:2)),...tracks);
  const packets=audio?.packets??[];
  const header=join(u32(mediaBytes+packets.reduce((total,packet)=>total+packet.length,0)+8),ascii('mdat'));
  return new Blob([ftyp,header,...samples.map(sample=>sample.data),...packets,movie],{type:'video/mp4'});
}

const canUseVideoEncoder = () => typeof VideoEncoder==='function'&&typeof VideoFrame==='function';
function yieldFrame() {
  return new Promise(resolve=>{
    const channel=new MessageChannel();
    channel.port1.onmessage=()=>{
      channel.port1.close();channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

function waitForEncoder(encoder,signal) {
  return new Promise(resolve=>{
    const timeout=setTimeout(done,60);
    encoder.addEventListener('dequeue',done,{once:true});
    signal.addEventListener('abort',done,{once:true});
    if(encoder.encodeQueueSize<6||signal.aborted) done();
    function done() {
      clearTimeout(timeout);
      encoder.removeEventListener('dequeue',done);
      signal.removeEventListener('abort',done);
      resolve();
    }
  });
}

async function exactConfig(settings) {
  if(!canUseVideoEncoder()) return null;
  const base={width:WIDTH,height:HEIGHT,framerate:settings.fps,
    bitrate:Math.min(8500000,Math.floor(76*1024**2*8/settings.duration)),
    bitrateMode:'constant',latencyMode:'realtime',avc:{format:'avc'}};
  for(const codec of ['avc1.42002a','avc1.420033','avc1.4d002a']) {
    try {
      const proposed={...base,codec};
      const response=await VideoEncoder.isConfigSupported(proposed);
      if(!response.supported) continue;
      if(!settings.exportSound) return {video:proposed};
      if(typeof AudioEncoder!=='function'||typeof AudioData!=='function') return null;
      const audio={codec:'mp4a.40.2',sampleRate:audioRate,numberOfChannels:1,bitrate:96000,aac:{format:'aac'}};
      return (await AudioEncoder.isConfigSupported(audio)).supported?{video:proposed,audio}:null;
    } catch {}
  }
  return null;
}

async function encodeNotes(events,duration,signal,config) {
  const length=audioRate*duration,pcm=new Float32Array(length);
  for(const event of events) {
    const start=Math.round(event.time*audioRate),frequency=TAU*noteFrequency(event.pitch)/audioRate;
    for(let i=0;i<Math.min(.18*audioRate,length-start);i++) {
      const amplitude=i<.017*audioRate
        ?.0001*(700**(i/(.017*audioRate)))
        :.07*((1/700)**((i/audioRate-.017)/.163));
      pcm[start+i]+=amplitude*Math.sin(i*frequency);
    }
  }
  const packets=[];
  let description,problem,firstTimestamp;
  const encoder=new AudioEncoder({
    output(chunk,metadata) {
      firstTimestamp??=chunk.timestamp;
      if(metadata.decoderConfig?.description) {
        description=new Uint8Array(metadata.decoderConfig.description).slice();
      }
      const packet=new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      packets.push(packet);
    },
    error(error) {problem=error;},
  });
  try {
    encoder.configure(config);
    const buffer=new Float32Array(1024);
    for(let start=0;start<length;start+=buffer.length) {
      while(encoder.encodeQueueSize>=6&&!problem&&!signal.aborted) await waitForEncoder(encoder,signal);
      signal.throwIfAborted();
      if(problem) throw problem;
      buffer.fill(0);buffer.set(pcm.subarray(start,start+buffer.length));
      const frame=new AudioData({format:'f32',sampleRate:audioRate,numberOfChannels:1,
        numberOfFrames:buffer.length,timestamp:Math.round(start*1e6/audioRate),data:buffer});
      try {encoder.encode(frame);} finally {frame.close();}
    }
    await encoder.flush();
    signal.throwIfAborted();
    if(problem) throw problem;
    if(!description||!packets.length) throw new Error('Видеокодировщик не вернул звуковую дорожку.');
    return {config:description,packets,delay:Math.max(0,Math.round(-firstTimestamp*audioRate/1e6))};
  } finally {if(encoder.state!=='closed') encoder.close();}
}

async function encodeExact(settings,canvas,progress,signal,{video,audio}) {
  const player=new ReelPlayer(canvas,settings.reel);
  const samples=[],frames=settings.duration*settings.fps;
  let decoderConfig,problem;
  const encoder=new VideoEncoder({
    output(chunk,metadata) {
      if(metadata.decoderConfig?.description) {
        decoderConfig=new Uint8Array(metadata.decoderConfig.description).slice();
      }
      const data=new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({data,key:chunk.type==='key',index:Math.round(chunk.timestamp*settings.fps/1e6)});
    },
    error(error) {problem=error;},
  });
  const pending=()=>{signal.throwIfAborted();if(problem)throw problem;};
  try {
    encoder.configure(video);
    let sliceEnd=performance.now()+12;
    for(let i=0;i<frames;i++) {
      pending();
      while(encoder.encodeQueueSize>=6) {
        await waitForEncoder(encoder,signal);
        pending();
      }
      const time=i/settings.fps;
      player.draw(time);
      const timestamp=Math.round(time*1e6);
      const duration=Math.round((i+1)*1e6/settings.fps)-timestamp;
      const frame=new VideoFrame(canvas,{timestamp,duration});
      try {encoder.encode(frame,{keyFrame:i%(settings.fps*2)===0});}
      finally {frame.close();}
      if(i%8===0) progress(i/frames);
      if(performance.now()>=sliceEnd) {
        await yieldFrame();
        sliceEnd=performance.now()+12;
      }
    }
    await encoder.flush();
    pending();
    if(!decoderConfig || samples.length!==frames || samples.some((sample,i)=>sample.index!==i)) {
      throw new Error('Видеокодировщик пропустил или переставил кадры.');
    }
    const sound=audio?await encodeNotes(player.events,settings.duration,signal,audio):null;
    return makeMp4(decoderConfig,samples,settings.fps,WIDTH,HEIGHT,sound);
  } finally {
    if(encoder.state!=='closed') encoder.close();
  }
}

async function recordFallback(settings,canvas,progress,signal,context) {
  if(!canvas.captureStream||typeof MediaRecorder!=='function') {
    throw new Error('Этот браузер не поддерживает запись Canvas. Открой студию в Chrome или Safari.');
  }
  const player=new ReelPlayer(canvas,settings.reel);
  player.draw(0);
  let output;
  if(settings.exportSound) {
    if(!context) throw new Error('Браузер не смог открыть звуковой движок.');
    await context.resume();
    output=context.createMediaStreamDestination();
  }
  const stream=canvas.captureStream(settings.fps);
  if(output) for(const track of output.stream.getAudioTracks()) stream.addTrack(track);
  const types=output?['video/mp4','video/webm;codecs=vp8,opus','video/webm']
    :['video/mp4','video/webm;codecs=vp8','video/webm'];
  const type=types.find(item=>MediaRecorder.isTypeSupported(item));
  const options={videoBitsPerSecond:Math.min(7850000,Math.floor(76*1024**2*8/settings.duration))};
  let recorder;
  try {recorder=new MediaRecorder(stream,type?{...options,mimeType:type}:options);}
  catch(error) {for(const track of stream.getTracks()) track.stop();throw error;}
  return new Promise((resolve,reject)=>{
    const chunks=[];
    const total=settings.duration;
    let animation=0,activated=0,warm=0,finish=0,recordingError,noteOffset=0;
    function cleanup() {
      cancelAnimationFrame(animation);
      signal.removeEventListener('abort',cancel);
      for(const track of stream.getTracks()) track.stop();
    }
    function cancel() {
      if(recorder.state!=='inactive') recorder.stop();
    }
    function paint(now) {
      if(!warm) warm=now;
      if(!activated&&now-warm>700) activated=now;
      const time=activated?Math.min(total,(now-activated)/1000):0;
      player.draw(time);
      if(output) while(noteOffset<player.events.length) {
        scheduleNote(context,output,player.events[noteOffset++].pitch,context.currentTime);
      }
      progress(time/total);
      if(time>=total) {
        finish ||= now;
        if(now-finish>=420) {cancel();return;}
      }
      animation=requestAnimationFrame(paint);
    }
    recorder.ondataavailable=event=>{
      if(!event.data.size) return;
      chunks.push(event.data);
      activated ||= performance.now();
    };
    recorder.onerror=event=>{recordingError=event.error??new Error('Ошибка записи видео.');};
    recorder.onstop=()=>{
      cleanup();
      if(signal.aborted) {reject(signal.reason);return;}
      if(recordingError) {reject(recordingError);return;}
      if(!chunks.length){reject(new Error('Запись пуста. Проверь поддержку видео в браузере.'));return;}
      resolve(new Blob(chunks,{type:recorder.mimeType||chunks[0].type}));
    };
    try {
      signal.throwIfAborted();
      signal.addEventListener('abort',cancel,{once:true});
      recorder.start(250);
      animation=requestAnimationFrame(paint);
    } catch(error) {cleanup();reject(error);}
  });
}
