// Use the same locked parser as the application's ESLint. No route is evaluated.
import { parse } from "espree";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { API_CORS_HEADERS } from "../../src/shared/utils/cors.js";
import { ollamaModels } from "../../open-sse/config/ollamaModels.js";
import { LOCALES } from "../../src/i18n/config.js";
const root = fileURLToPath(new URL("../../src/app/api/", import.meta.url));
const routes = readdirSync(root,{recursive:true}).map(p=>p.replaceAll("\\","/")).filter(p=>p.endsWith("/route.js")).sort().map(file=>{
  const code=readFileSync(root+file,"utf8");
  const ast=parse(code,{ecmaVersion:"latest",sourceType:"module"});
  const methods=[];
  for (const node of ast.body.filter(node=>node.type==="ExportNamedDeclaration")){
    const names=[node.declaration?.id?.name,...(node.specifiers||[]).map(s=>s.exported.name),...(node.declaration?.declarations||[]).map(d=>d.id.name)];
    methods.push(...names.filter(n=>/^(GET|POST|OPTIONS|PUT|PATCH|DELETE|HEAD)$/.test(n)));
  }
  if (!methods.length) throw Error(file);
  return {path:"/api/"+file.slice(0,-9),methods,allow:code.match(/"Access-Control-Allow-Methods":\s*"([^"]+)"/)?.[1]??methods.join(", ")};
});
const output = new URL("../catalog/routes.json",import.meta.url);
const data=JSON.stringify({routes,cors:API_CORS_HEADERS,ollama:ollamaModels,locales:LOCALES},null,2)+"\n";
if(process.argv.includes("--check")){if(readFileSync(output,"utf8")!==data)throw Error("Route catalog drift");}
else writeFileSync(output,data);
console.log(routes.length,"routes,",routes.reduce((n,r)=>n+r.methods.length,0),"explicit operations");
