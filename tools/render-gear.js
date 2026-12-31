'use strict';

// Optional art build. Requires Playwright and Chromium. Bake the exact rig
// into compact transparent sprite sheets so Lite works with WebGL disabled.
// Regenerate after changing a character, weapon, or pose in models.js.
// Use --roam for the explorer, --locals for the campus characters.
// --output DIR stages the sheets.
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const project=path.resolve(__dirname,'..');
const {values:{roam:explorer,locals,output}}=require('node:util').parseArgs({
  options:{roam:{type:'boolean',default:false},locals:{type:'boolean',default:false},output:{type:'string'}}
});
const roam=locals||explorer;
const target=output?path.resolve(output):path.join(project,'assets/arena');
async function render() {
  fs.mkdirSync(target,{recursive:true});
  const browser=await chromium.launch({chromiumSandbox:true,
    executablePath:process.env.CHROMIUM || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    args:['--use-gl=angle','--use-angle=swiftshader']
  });
  try {
    const page=await browser.newPage();
    for(const file of ['src/walk/core.js','src/arena/movement.js','src/arena/rules.js','src/arena/navigation.js',
                         'src/arena/spawns.js','server/duel.js',
                         'src/arena/effects.js','src/arena/models.js']) {
      await page.addScriptTag({path:path.join(project,file)});
    }
    for(const hand of roam?[false]:[true,false]) {
      const pixels=await page.evaluate(({hand,roam,locals})=>{
        const canvas=document.createElement('canvas');
        const W=canvas.width=hand?936:192,H=canvas.height=hand?416:192;
        const atlas=document.createElement('canvas');
        // Five directions cover both sides of an unarmed visitor by mirroring.
        const cols=hand?4:locals?5:8,rows=hand?6:locals?16:roam?20:16;
        atlas.width=cols*W;atlas.height=rows*H;
        const ctx=atlas.getContext('2d',{alpha:true});
        const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,premultipliedAlpha:true,preserveDrawingBuffer:true});
        gl.enable(gl.DEPTH_TEST);gl.clearColor(0,0,0,0);
        const resource=key=>gl['create'+key]();
        function program(v,f) {
          const p=resource('Program');
          for(const [type,text] of [[gl.VERTEX_SHADER,v],[gl.FRAGMENT_SHADER,f]]) {
            const s=gl.createShader(type);
            gl.shaderSource(s,'#version 300 es\nprecision highp float;\n'+text);
            gl.compileShader(s);gl.attachShader(p,s);
          }
          gl.linkProgram(p);
          if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getAttachedShaders(p).map(s=>gl.getShaderInfoLog(s)).join());
          return {p,at:n=>gl.getUniformLocation(p,n)};
        }
        const seed=new Uint8Array(256*256);
        let state=93;
        for(let j=0;j<seed.length;j++) {state=Math.imul(state,1664525)+1013904223;seed[j]=state>>>24;}
        gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,resource('Texture'));
        gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,256,256,0,gl.RED,gl.UNSIGNED_BYTE,seed);
        gl.generateMipmap(gl.TEXTURE_2D);
        const view='uniform vec3 eye; uniform mat3 basis; uniform vec2 focal; vec4 project(vec3 p){return '+
          (hand ? 'vec4(p.xy*focal*.8,p.z-.22,p.z);' : 'vec4(p.xy/6.68,(p.z-20.)/34.,1.);')+'}';
        const lighting=[
          'uniform sampler2D grain;uniform vec3 eye;uniform vec4 flashPoint;const vec3 sun=vec3(-1.12,1.,.57);',
          'const vec3 directLight=vec3(1.34,1.092,.817)/vec3(.85,.89,.94),skyLight=vec3(.43,.57,.75);',
          'float exposureAt(vec3 p,vec3 n){return .86;}',
          'vec3 hot(vec3 p,vec3 n){return vec3(.0);}',
          'vec3 reflected(vec3 p,vec3 r){return mix(vec3(.054,.068,.076),vec3(.54,.71,.89),smoothstep(-.12,.47,r.y));}',
          'vec3 indirect(vec3 p,vec3 n){return vec3(.29,.37,.45)*(.837+n.y*.39);}',
          'vec3 film(vec3 c){vec3 x=max(c,vec3(.001));return pow(clamp((x*(2.32*x+.145))/(x*(2.1*x+.98)+.13),0.,1.),vec3(.45455));}',
          'vec3 fog(vec3 c,float d,vec3 p){return c;}'
        ].join('\n');
        const models=createModels(gl,{program,resource,view,lighting,setLighting(){}},buildArenaMeshes(roam,locals));
        const camera={eye:[0,5.6,20],basis:[1,0,0,0,1,0,0,0,-1],focal:[1,1],flash:[0,0,0,0]};
        if(hand) {
          // Units of 520 px per viewport height. Include overscan below the
          // viewport for the recoil and sprint animations in the canvas view.
          gl.viewport(348-730,312-325,1460,650);
        } else gl.viewport(0,0,W,H);
        for(let line=0;line<rows;line++) for(let col=0;col<cols;col++) {
          // One idle pose, six steps and a conversation gesture per hairstyle.
          const talking=locals && line%8===7;
          const row=locals ? (talking?0:line%8) : line;
          gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
          const gun=roam?0:hand?row:row>10?row-10:0;
          const low=!hand && (row===7||row===9||row>=16);
          const p={weapon:gun,x:0,y:low?6.75:10,z:0,crouch:+low,slide:!hand&&row===9?26:0,
            vx:0,vy:0,vz:0,grounded:hand||row!==8,yaw:hand?0:col*Math.PI/4,pitch:0,
            equip:0,ads:+(hand && col===1),reload:!roam && (hand?col===2:row===10)?ArenaGame.WEAPONS[gun].reload*.545:0};
          const stride=row>=1 && row<=6;
          const fx={id:0,now:1400,elapsed:0,land:0,swayX:0,swayY:0,bob:0,
            colors:[hand?'#bce858':'#ff00fa'],steps:[{total:stride?(row-1)/3:0,weight:+stride}],
            kick:hand&&col===3?.62:0,flashes:hand&&col===3?[1361]:[]};
          if(!hand) {
            if(locals) {
              p.npc=true;p.id=line<8?'krishna':'maya';p.talking=talking;
              fx.elapsed=talking?213:0;
            }
            // Preserve the same gait from all eight viewing angles. A fixed
            // world velocity would bake a strafe and backpedal in other columns.
            const sprint=roam && row>=10 && row<16,duck=roam && row>=16;
            const speed=sprint?46:duck?14:stride||row===8||row===9?28:0;
            p.vx=speed*Math.sin(p.yaw);p.vz=-speed*Math.cos(p.yaw);
            p.sprint=sprint;
            fx.roam=roam;
            fx.steps[0]={total:sprint?(row-10)/3:duck?(row-16)/2:stride?(row-1)/3:0,
              weight:duck?14/27:+(stride||sprint),sprint:+sprint};
          }
          models.setup(camera,hand);
          if (hand) models.first(p,fx,1460/650);
          else {
            const tip=models.person(p,fx,0);
            if(roam && tip)throw Error('Free roam rig still has a weapon');
          }
          ctx.drawImage(canvas,W*col,H*line);
          const error=gl.getError();
          if(error) throw Error('WebGL '+error);
        }
        return atlas.toDataURL('image/webp',locals ? .84 : .932).split(',')[1];
      },{hand,roam,locals});
      const name=locals?'locals.webp':roam?'roam.webp':hand?'gear.webp':'players.webp';
      const file=path.join(target,name);
      fs.writeFileSync(file,Buffer.from(pixels,'base64'));
      console.log('Rendered',name,fs.statSync(file).size,'bytes');
    }
  } finally {await browser.close();}
}
render().catch(error=>{console.error(error);process.exitCode=1;});
