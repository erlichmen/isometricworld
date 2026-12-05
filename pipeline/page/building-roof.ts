import {ShapeUtils,Vector2} from 'three';
type P2=[number,number];type P3=[number,number,number];
/** Clip original roof triangles, rather than the concave outline, so no face bridges a concave notch. */
export function gabledRoof(ring:P2[],eaves:number,peak:number){
  let dx=1,dy=0,longest=0;
  for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length],x=b[0]-a[0],y=b[1]-a[1],length=Math.hypot(x,y);if(length>longest){longest=length;dx=x/length;dy=y/length;}}
  const origin=ring[0],uv=(p:P2):P2=>[(p[0]-origin[0])*dx+(p[1]-origin[1])*dy,-(p[0]-origin[0])*dy+(p[1]-origin[1])*dx];
  const values=ring.map(p=>uv(p)[1]),lo=Math.min(...values),hi=Math.max(...values),middle=(lo+hi)/2,half=(hi-lo)/2;
  const distance=(p:P2)=>uv(p)[1]-middle;
  const height=(p:P2)=>eaves+(peak-eaves)*Math.max(0,1-Math.abs(distance(p))/Math.max(half,1e-6));
  const intersection=(a:P2,b:P2):P2=>{const t=distance(a)/(distance(a)-distance(b));return[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];};
  const triangles:P3[][]=[];
  for(const indices of ShapeUtils.triangulateShape(ring.map(p=>new Vector2(...p)),[])){
    for(const side of [-1,1]){
      const input=indices.map(i=>ring[i]),polygon:P2[]=[];
      for(let i=0;i<input.length;i++){
        const a=input[i],b=input[(i+1)%input.length],aInside=distance(a)*side>=0,bInside=distance(b)*side>=0;
        if(aInside)polygon.push(a);if(aInside!==bInside)polygon.push(intersection(a,b));
      }
      for(let i=1;i+1<polygon.length;i++){
        const tri=[polygon[0],polygon[i],polygon[i+1]];
        const area=(tri[1][0]-tri[0][0])*(tri[2][1]-tri[0][1])-(tri[1][1]-tri[0][1])*(tri[2][0]-tri[0][0]);
        if(area<0)[tri[1],tri[2]]=[tri[2],tri[1]];
        if(Math.abs(area)>1e-8)triangles.push(tri.map(p=>[p[0],p[1],height(p)]));
      }
    }
  }
  const edges:[P3,P3][]=[];
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];
    const points=distance(a)*distance(b)<0?[a,intersection(a,b),b]:[a,b];
    for(let j=0;j+1<points.length;j++)edges.push([[...points[j],height(points[j])],[...points[j+1],height(points[j+1])]]);
  }
  return {triangles,edges,uv,span:hi-lo,height};
}
