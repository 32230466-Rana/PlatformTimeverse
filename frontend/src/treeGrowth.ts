// This is presentation-only. Production must supply server-confirmed donated minutes.
export const treeStages = [
  {name:'Seedling',src:'/assets/tree-seedling.webp',minimum:0},
  {name:'Sapling',src:'/assets/tree-sapling.webp',minimum:60},
  {name:'Young blossom',src:'/assets/tree-young.webp',minimum:180},
  {name:'In full bloom',src:'/assets/community-tree.webp',minimum:420},
] as const;
export function growthScale(fundedMinutes:number) {
  const safe=Number.isFinite(fundedMinutes)?Math.max(0,fundedMinutes):0;
  // The first few gifts make a visibly larger difference. Later growth is bounded.
  return .19+.81*(1-Math.exp(-safe/450));
}
export function growthStage(fundedMinutes:number){
  const safe=Number.isFinite(fundedMinutes)?Math.max(0,fundedMinutes):0;
  if(safe>=420)return 3;if(safe>=180)return 2;if(safe>=60)return 1;return 0;
}
