import assert from 'node:assert/strict';
import {test} from 'node:test';
import {growthScale,growthStage} from '../src/treeGrowth.ts';
test('growth starts with a truly small seedling and visibly increases for the first donation',()=>{
 assert.equal(growthStage(0),0);
 assert.equal(growthScale(0),.19);
 assert.equal(growthStage(60),1);
 assert.ok(growthScale(60)>growthScale(0)+.09);
});
test('stage transitions and total scale are monotonic',()=>{
 let lastScale=0,lastStage=0;
 for(let m=0;m<=10000;m++){const s=growthScale(m),stage=growthStage(m);assert.ok(s>=lastScale&&s<=1);assert.ok(stage>=lastStage);lastScale=s;lastStage=stage}
 assert.equal(growthStage(180),2);assert.equal(growthStage(420),3);
});
test('invalid or negative totals cannot shrink below seedling',()=>{
 assert.equal(growthScale(-10),.19);assert.equal(growthScale(NaN),.19);assert.equal(growthStage(-10),0);
});
