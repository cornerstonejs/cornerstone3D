/** Categorical reconstruction identical to CanvasActor/sampleSmoothLabel.
 * Vote for one of the four closest labels. Only the transition band needs
 * all nine texture reads. The outline samples this very same boundary. */
const smoothSampler = `
vec4 csVote(vec4 candidates,float label,float weight){
  return vec4(equal(candidates,vec4(label))) * weight;
}
float csLabelAt(vec2 uv) {
  vec2 size = vec2(textureSize(texture1, 0));
  vec2 center = floor(uv*size)+0.5;
  vec2 p = uv*size-center;
  vec2 delta = abs(p);
  vec2 tail = 1.0 - 2.0*delta;
  vec2 w0 = (tail*tail*tail)/12.0;
  vec2 w1 = 1.0 - delta - 2.0*w0;
  vec2 w2 = delta + w0;
  vec2 t = center/size;
  float a = texture2D(texture1,t).r;
  if (w1.x*w1.y > 0.5) return a;
  vec2 stepSize = (step(vec2(0.0),p)*2.0-1.0)/size;
  vec2 x = vec2(stepSize.x,0.0);
  vec2 y = vec2(0.0,stepSize.y);
  vec4 c=vec4(a, texture2D(texture1,t+x).r, texture2D(texture1,t+y).r, texture2D(texture1,t+x+y).r);
  if(all(equal(c,vec4(a)))) return a;
  vec4 votes=csVote(c,a,w1.x*w1.y) + csVote(c,c.y,w2.x*w1.y)
    + csVote(c,c.z,w1.x*w2.y) + csVote(c,c.w,w2.x*w2.y)
    + csVote(c,texture2D(texture1,t-x).r,w0.x*w1.y)
    + csVote(c,texture2D(texture1,t-y).r,w1.x*w0.y)
    + csVote(c,texture2D(texture1,t-x+y).r,w0.x*w2.y)
    + csVote(c,texture2D(texture1,t+x-y).r,w2.x*w0.y)
    + csVote(c,texture2D(texture1,t-x-y).r,w0.x*w0.y);
  float best=max(max(votes.x,votes.y),max(votes.z,votes.w));
  return votes.x==best ? a : (votes.y==best ? c.y : (votes.z==best ? c.z : c.w));
}
`;

export function smoothLabelmapShader(fragment) {
  const main = fragment.indexOf('void main');
  const center =
    'texture2D(texture1, getSliceCoords(centerPosIS, sliceAxis)).r';
  const neighbor =
    'texture2D(texture1, getSliceCoords(neighborPosIS, sliceAxis)).r';
  const edge = 'texture2D(texture1, neighborSliceCoords).r';
  if (
    main < 0 ||
    !fragment.includes(center) ||
    !(fragment.includes(neighbor) || fragment.includes(edge))
  )
    return fragment;
  return (
    fragment.slice(0, main) +
    smoothSampler +
    fragment
      .slice(main)
      .replace(center, 'csLabelAt(getSliceCoords(centerPosIS, sliceAxis))')
      .replace(neighbor, 'csLabelAt(getSliceCoords(neighborPosIS, sliceAxis))')
      .replace(edge, 'csLabelAt(neighborSliceCoords)')
  );
}
