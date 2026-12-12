// The three mixes share a landscape, drawn at the actual banner dimensions.
const palettes = [
  ['#44368e','#a876d9','#fa99b1','#ffd396','#fff3ce','#ffb9a6','#915aaa','#443083','#141334'],
  ['#101652','#36469b','#9677c5','#feb5c9','#fff4fa','#ffc7ed','#524991','#2c296b','#0f1038'],
  ['#173961','#507eac','#94c9da','#ffd2a1','#fff0d1','#ffc799','#50729a','#264770','#102038']
];

export function landscape(canvas, index) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(2, devicePixelRatio);
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const c = canvas.getContext('2d');
  c.scale(ratio, ratio);
  let seed = 42 + index;
  function random() {
    seed = Math.imul(1664525, seed) + 1013904223 >>> 0;
    return seed / 4294967296;
  }
  const [top, sky, rose, horizon, light, gleam, far, mid, dark] = palettes[index];
  const sx = w * (w < 530 ? .785 : .712), sy = h * .373, r = h * .155, lake = h * .646;
  function gradient(y, end, ...colors) {
    const g = c.createLinearGradient(0, y, 0, end);
    colors.forEach((v,i) => g.addColorStop(i/(colors.length-1),v));
    return g;
  }
  function dot(x,y,radius,color) {
    c.beginPath();
    c.arc(x,y,radius,0,Math.PI*2);
    c.fillStyle = color;
    c.fill();
  }
  function line(x,y,dx,dy,color,width=1) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath(); c.moveTo(x,y); c.lineTo(x+dx,y+dy); c.stroke();
  }
  c.fillStyle = gradient(0,lake,top,sky,rose,horizon);
  c.fillRect(0,0,w,h);
  const glow = c.createRadialGradient(sx,sy,r*.6,sx,sy,h*1.27);
  glow.addColorStop(0,gleam); glow.addColorStop(.32,rose+'88'); glow.addColorStop(1,rose+'00');
  c.fillStyle = glow; c.fillRect(0,0,w,lake);
  for(let i=0;i<w*.32;i++){
    const x=random()*w, y=random()*h*.41, size=random()**4*1.1+.17;
    dot(x,y,size,'rgba(255,250,232,'+random()*.88+')');
    if(size>1.2) {
      line(x,y-3,0,6,'#ffebf6bb',.7); line(x-2,y,4,0,'#ffebf6bb',.7);
    }
  }
  for (const [x,y,l] of [[.48,.22,.32],[.85,.09,.22]]) {
    const g=c.createLinearGradient(w*x,h*y,w*x+h*l,h*y-h*l*.44);
    g.addColorStop(0,'#fff5edcc'); g.addColorStop(1,'#fff0e900');
    line(w*x,h*y,h*l,-h*l*.44,g,1.2);
  }
  c.shadowColor=light; c.shadowBlur=25;
  dot(sx,sy,r,gradient(sy-r,sy+r,light,light,gleam));
  c.shadowBlur=0;
  for (let i=0;i<64;i++){
    const x=random()*w, y=(random()*.36+.21)*h;
    const l=(.05+random()**2*.5)*h;
    const g=c.createLinearGradient(x-l,y,x+l,y);
    g.addColorStop(0,gleam+'00'); g.addColorStop(.5,light+'56');g.addColorStop(1,rose+'00');
    c.fillStyle=g;
    c.beginPath(); c.ellipse(x,y,l,random()**2*.011*h+.45,-.029,0,Math.PI*2);c.fill();
  }
  c.fillStyle=gradient(lake,h,horizon,rose,far,mid);
  c.fillRect(0,lake,w,h-lake);
  for(let i=0;i<w*2;i++) {
    const d=random(), y=lake+(h-lake)*d;
    const reflection=i%3;
    const x=reflection ? sx+(random()-random())*(.23+d*.58)*h : w*random();
    const len=(1+random()**2*17)*(d+.3);
    line(x,y,len,0,reflection ? (random()<.35?light+'a4':gleam+'61') : mid+'4a',.3+random()*1.4);
  }
  function pine(x,y,height,color){
    c.fillStyle=color;
    c.beginPath();c.moveTo(x,y-height);
    for(let dir=-1;dir<=1;dir+=2) {
      for(let i=0;i<11;i++){
        const f = (dir<0 ? i+1 : 11-i)/12;
        const width=dir*height*(.015+f*(.075+random()*.105));
        c.lineTo(x+width*(dir<0?1:.48),y-height*(1-f));
        c.lineTo(x+width*(dir<0?.48:1),y-height*(1-f));
      }
      if(dir<0)c.lineTo(x,y);
    }
    c.closePath(); c.fill();
    c.fillRect(x-height*.009,y-height*.58,height*.018,height*.58);
  }
  // Overlapping headlands. Every successive layer obscures a little more of the lake.
  for(let k=0;k<6;k++) {
    const edge=lake+k*k*h*.0147;
    const color=[far+'82',far+'bd',mid+'b0',mid,'#242054',dark][k];
    const ridge=gradient(edge-.3*h,edge,color,[rose+'90',far,mid,mid,'#2d235d',dark][k]);
    const points=[];
    let noise=0;
    for(let x=0;x<w+2;x++){
      const a=(x-sx)/w, t=x/h;
      noise=noise*.93+(random()-.5)*.006*h;
      const height=h*(.057-k*.022-k*k*.012 + Math.abs(a)*(1.1+k*k*.068)
        +.044*Math.sin(t*13+k*17)+.021*Math.sin(t*35+k*2)+.047*Math.cos(t*5+k*2))+noise;
      const shore = Math.abs(a) - (.034 + .021*k);
      const coast = k<2 ? height : Math.min(height, shore*h*2.7);
      const y=edge-Math.max(0,coast);
      points.push([x,y]);
    }
    c.beginPath();c.moveTo(0,edge);
    for(const [x,y] of points)c.lineTo(x,y);
    c.lineTo(w+2,edge); c.closePath();c.fillStyle=ridge;c.fill();
    if(k>1) for(const [x,y] of points){
      if(y<edge-3 && random()<.41) pine(x,y+4,(random()**3*.004*k*k+.01)*h+4,color);
    }
  }
  for(let i=0;i<105;i++){
    const right=i%2, pos=random();
    const x=(right ? 1-pos*.115 : pos*.415)*w;
    pine(x,h*1.08,h*(.23+random()*.63)*(1-pos*.74),dark);
  }
  // Sail, mast and broken reflection.
  const x=sx-h*.145,y=h*.807,s=h*.105;
  c.fillStyle=dark;
  c.beginPath();c.moveTo(x-12,y);c.lineTo(x+11,y);c.lineTo(x+7,y+3);c.lineTo(x-8,y+3);c.fill();
  c.beginPath();c.moveTo(x-1,y-s);c.lineTo(x-1,y-2);c.lineTo(x-10,y-2);c.fill();
  c.beginPath();c.moveTo(x+1,y-s*.8);c.lineTo(x+1,y-2);c.lineTo(x+8,y-2);c.fill();
  for(let i=0;i<10;i++)line(x-random()*7,y+5+1.6*i,random()*12,0,dark+'66',1.1);
  for (const [a,b,n] of [[-.34,.32,5],[-.39,.36,3.6],[-.29,.39,3],[.31,.25,4],[.365,.216,2.6]]) {
    const x=sx+a*h,y=b*h;
    c.beginPath(); c.moveTo(x-n,y-n*.4);c.quadraticCurveTo(x-n*.3,y-n*.35,x,y+n*.3);
    c.quadraticCurveTo(x+n*.3,y-n*.5,x+n,y-n*.57);c.strokeStyle=dark;c.lineWidth=1.15;c.stroke();
  }
}
