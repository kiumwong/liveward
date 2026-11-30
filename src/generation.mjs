import {DESIGN_BRIEF,embedArtwork} from "../public/design.js";
export const MODELS=Object.freeze({
  qwen:{id:"@cf/qwen/qwen2.5-coder-32b-instruct",label:"Qwen 2.5 Coder",max:6144},
  glm:{id:"@cf/zai-org/glm-4.7-flash",label:"GLM 4.7 Flash",max:8192},
  gpt:{id:"@cf/openai/gpt-oss-120b",label:"GPT-OSS 120B",max:8192}
});
export function chooseModel(key,configured){
  if(key!==undefined&&key!=="auto"){if(typeof key!=="string"||!Object.hasOwn(MODELS,key))return null;return MODELS[key];}
  return Object.values(MODELS).find(m=>m.id===configured)||MODELS.qwen;
}
export function generationMessages(prompt,html){
  return [{role:"system",content:DESIGN_BRIEF},{role:"user",content:prompt+(html?"\n\nExisting HTML to revise:\n"+html:"")}];
}
export async function generateText(provider,model,messages){
  const result=await provider.run(model.id,{messages,max_tokens:model.max});
  const text=result?.choices?.[0]?.message?.content??result?.response??result?.output_text;
  if(typeof text!=="string")throw Error("No model response");
  return embedArtwork(text);
}
