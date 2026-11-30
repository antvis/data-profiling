const darkTheme = 'color-scheme:dark;--paper:#181a1c;--ink:#efefef;--muted:#b1b4b8;--line:#3a3e43;--accent:#92b7f1;--alert:#f2a48e;--wash:#202225;--head:#2a2e33;--type-lightness:64%;';
export const css = `
:root{color-scheme:light;--paper:#fff;--ink:#202020;--muted:#62666a;--line:#e8e8e8;--accent:#2c5792;--alert:#a4442d;--wash:#fafafa;--head:#f1f3f5;--type-lightness:46%}
:root[data-theme=dark]{${darkTheme}}
@media(prefers-color-scheme:dark){:root[data-theme=auto]{${darkTheme}}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.65 "Avenir Next","PingFang SC",sans-serif}header,main,footer{max-width:74rem;margin:auto;padding:2rem clamp(1rem,4vw,2.75rem)}header{padding-bottom:.5rem}main{padding-top:1rem}footer{border-top:1px solid var(--line);font-size:.78rem;color:var(--muted)}
h1,h2,h3{font-weight:600;letter-spacing:-.025em;overflow-wrap:anywhere}h1{font-size:clamp(1.8rem,4vw,2.4rem);line-height:1.25;margin:.25rem 0 .75rem}h2{font-size:1.3rem;margin:0 0 .7rem}h3{font-size:1.05rem;margin:0 0 .8rem}.eyebrow{color:var(--muted);font-size:.7rem;letter-spacing:.18em;text-transform:uppercase}.subtitle,.section-note,.muted{color:var(--muted)}.subtitle{margin:0;font-size:.85rem}.section-note{font-size:.8rem;margin:0 0 1rem}
a{color:inherit;text-underline-offset:4px}a:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:4px}nav{display:flex;flex-wrap:wrap;gap:.4rem 1.15rem;font-size:.8rem;margin:.9rem 0}nav a{text-decoration:none}nav a:hover{text-decoration:underline}.index{padding:.4rem 0 1rem;border-bottom:1px solid var(--line);color:var(--muted)}section+section{margin-top:2.5rem;padding-top:2rem;border-top:1px solid var(--line)}.report-section{padding:1.5rem 0;border-bottom:1px solid var(--line);scroll-margin-top:1rem}
.overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.65rem;margin:1rem 0}
.overview:has(>div:nth-child(5)){grid-template-columns:repeat(3,minmax(0,1fr))}
.overview>div{padding:.75rem .9rem;background:var(--wash);border:1px solid var(--line);border-radius:.75rem;min-width:0}
.overview-note{display:block;margin-top:.25rem;color:var(--muted);font-size:.8rem;letter-spacing:0}
dt{font-size:.74rem;color:var(--muted)}dd{margin:.25rem 0 0;font-size:1.65rem;line-height:1.25;font-weight:500;letter-spacing:-.035em;overflow-wrap:anywhere}dd .muted{font-size:.85rem;letter-spacing:0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:1rem;align-items:start}.grid>*{min-width:0}
.type-distribution{padding:.4rem 0}
.type-heading{font-size:.8rem;font-weight:600}
.type-track{display:flex;gap:2px;height:.45rem;margin:.5rem 0;border-radius:1rem;overflow:hidden}
.type-track>span,.type-legend>li::before{background:hsl(var(--type-hue) 38% var(--type-lightness))}
.type-track>span{flex:var(--share)}
.type-legend{display:flex;flex-wrap:wrap;gap:.35rem 1rem;padding:0;margin:.65rem 0 0;list-style:none;font-size:.76rem}
.type-legend>li{display:inline-flex;align-items:center;gap:.35rem;max-width:100%;overflow-wrap:anywhere}
.type-legend>li::before{content:"";flex:none;width:.55rem;height:.55rem;border-radius:2px}
.type-legend .value{color:var(--muted)}
.column{border-top:1px solid var(--line);padding:.9rem 0;scroll-margin-top:1rem}.column>summary{font-size:.95rem;font-weight:600;overflow-wrap:anywhere}.column>summary .type{margin-left:.5rem;font-size:.72rem;font-weight:400;color:var(--muted)}summary{cursor:pointer}.column[open]>summary{margin-bottom:1rem}.column:target{border-color:var(--accent)}.column-stats{display:flex;flex-wrap:wrap;gap:.6rem 1.8rem;margin:.6rem 0 1.2rem}.column-stats dd{font-size:1rem;letter-spacing:0}.raw{margin-top:1rem;font-size:.8rem}.raw>summary{color:var(--muted);margin-bottom:.6rem}.table-scroll{overflow:auto;max-width:100%;max-height:32rem}table{border-collapse:collapse;width:100%;font-size:.78rem;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid var(--line);padding:.5rem .7rem;text-align:left;vertical-align:top;overflow-wrap:anywhere;min-width:5rem}th{font-weight:500}thead{background:var(--head);position:sticky;top:0}tbody tr:hover{background:var(--wash)}td table{min-width:15rem}code,.value{font-family:"SFMono-Regular",Consolas,monospace;font-size:.9em;white-space:pre-wrap;overflow-wrap:anywhere}.value-list{padding-left:1.5rem;margin:0}.value-list li+li{margin-top:.3rem}
.chart{margin:0;padding:1rem;border:1px solid var(--line);border-radius:1rem;background:var(--paper);min-width:0}.chart figcaption{font-size:.85rem;font-weight:600;margin-bottom:.9rem}.chart p{font-size:.76rem}.bars{list-style:none;padding:0;margin:0}.bars li{display:grid;grid-template-columns:minmax(4rem,28%) 1fr minmax(2rem,max-content);gap:.65rem;align-items:center;min-height:1.8rem;font-size:.78rem}.bar-label{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.bar-value{max-width:12rem;overflow-wrap:anywhere}.track{height:.55rem;background:var(--head);border-radius:2px;overflow:hidden}.track>span{height:100%;display:block;background:var(--accent)}.coverage .track>span{background:var(--alert)}
.histogram-layout{display:grid;grid-template-columns:minmax(2.5rem,max-content) 1fr;gap:.5rem}.scale{display:flex;flex-direction:column;justify-content:space-between;align-items:end;font-size:.7rem;color:var(--muted)}.histogram-plot{display:flex;align-items:end;min-width:0;height:10rem;border:solid var(--line);border-width:0 0 1px 1px;background:repeating-linear-gradient(to top,transparent 0 calc(25% - 1px),var(--line) calc(25% - 1px) 25%)}.histogram-plot>span{background:var(--accent);box-shadow:inset -1px 0 var(--paper)}.histogram-plot>span:hover{background:var(--alert)}.axis{display:flex;justify-content:space-between;gap:1rem;color:var(--muted);font-size:.7rem;margin-top:.4rem;overflow-wrap:anywhere}.axis>span{max-width:49%}.axis>span:last-child{text-align:right}.histogram .axis{padding-left:3rem}.lag-chart{width:100%;height:auto;display:block}.baseline{stroke:var(--line);stroke-width:1}.stem{stroke:var(--accent);stroke-width:2}
.column-link{color:var(--accent);text-decoration-color:color-mix(in srgb,var(--accent) 40%,transparent)}
.column-link:hover{text-decoration-color:currentColor}
.chart-note{color:var(--muted);font-size:.75rem;margin:.65rem 0 0}
.cloud-words{display:flex;align-content:center;align-items:baseline;justify-content:center;flex-wrap:wrap;gap:.15rem .75rem;min-height:9rem;padding:.65rem;margin:0;background:var(--wash);border-radius:.5rem;list-style:none}
.cloud-words>li{max-width:100%;color:var(--accent);font-size:var(--word-size);font-weight:600;line-height:1.2;overflow-wrap:anywhere}
.cloud-words>li:nth-child(3n){color:var(--ink)}
.size-axis-label{color:var(--muted);font-size:.7rem}
.size-layout{margin:.65rem .75rem 0 0}
.size-plot{position:relative;height:9rem;border:solid var(--line);border-width:0 0 1px 1px;background:repeating-linear-gradient(to top,transparent 0 calc(25% - 1px),var(--line) calc(25% - 1px) 25%)}
.size-dot{position:absolute;translate:-50% 50%;width:var(--dot-size);height:var(--dot-size);border:1px solid var(--accent);border-radius:50%;background:color-mix(in srgb,var(--accent) 50%,transparent)}
.size-dot:hover{background:var(--accent)}
.image-sizes .axis{margin-inline:3rem .75rem}
.strongest-pairs{margin:0 0 1.25rem}
.strongest-pairs h4{margin:0 0 .55rem;font-size:.88rem;font-weight:600}
.correlation-method{border-top:1px solid var(--line);padding:.65rem 0}
.correlation-method>summary{font-weight:600}
.correlation-method[open]>summary{margin-bottom:.6rem}
.coefficient{display:block;min-width:4rem;padding:.2rem .35rem;border-radius:.2rem;font-variant-numeric:tabular-nums;background:color-mix(in srgb,var(--accent) calc(var(--strength)*34%),transparent)}
.coefficient.negative{background:color-mix(in srgb,var(--alert) calc(var(--strength)*34%),transparent)}
.sample-rows,.row-plot{border-top:1px solid var(--line);padding:.65rem 0}
.sample-rows>summary,.row-plot>summary{font-weight:600}
.sample-rows[open]>summary,.row-plot[open]>summary{margin-bottom:.65rem}
.sample-rows .table-scroll th,.sample-rows .table-scroll td{max-width:17rem}
.report-section h4{margin:1rem 0 .55rem;font-size:.88rem;font-weight:600}
.report-section .strongest-pairs h4{margin-top:0}
.missing-pattern,.missing-correlation{margin-top:1rem}
.mask-scroll{overflow:auto;max-height:26rem;border:1px solid var(--line);border-radius:.45rem}
.mask-grid{min-width:calc(var(--mask-columns)*3.9rem);background:var(--wash)}
.mask-names{position:sticky;top:0;display:grid;grid-template-columns:repeat(var(--mask-columns),minmax(0,1fr));background:var(--head)}
.mask-names span{padding:.35rem .45rem;border-right:1px solid var(--line);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.72rem}
.mask-rows{display:block;width:100%;height:clamp(5rem,26vw,14rem);background:linear-gradient(to right,var(--line) 1px,transparent 1px);background-size:calc(100% / var(--mask-columns)) 100%}
.mask-rows path{fill:var(--alert)}
.missing-key{display:inline-flex;align-items:center;gap:.35rem;margin-inline-start:.45rem}
.missing-key::before{content:"";width:.65rem;height:.65rem;border-radius:2px;background:var(--alert)}
.plot-layout{display:grid;grid-template-columns:minmax(2rem,max-content) minmax(0,1fr);column-gap:.35rem}
.plot-layout .scale>span{max-width:clamp(2rem,11vw,6rem);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.plot-axis-name{color:var(--muted);font-size:.72rem;overflow-wrap:anywhere}
.plot-x-name,.plot-range{grid-column:2;padding-inline:1.5625%}
.plot-x-name{text-align:right}
.xy-plot{display:block;width:100%;height:clamp(8rem,18vw,12rem)}
.time-gaps svg{display:block;width:100%;height:2.35rem}
.plot-grid{fill:none;stroke:var(--line);vector-effect:non-scaling-stroke}
.scatter-dot{fill:var(--accent);opacity:.62}
.scatter-dot:hover{opacity:1}
.series-line{fill:none;stroke:var(--accent);stroke-width:1.6;vector-effect:non-scaling-stroke}
.series-gap{fill:var(--alert);opacity:.3}
.reproduction pre{margin:0;padding:.8rem;border:1px solid var(--line);border-radius:.45rem;background:var(--wash);white-space:pre-wrap;overflow-wrap:anywhere}
@media(min-width:52rem){
  .overview:has(>div:nth-child(5)){grid-template-columns:repeat(5,minmax(0,1fr))}
  .overview:has(>div:nth-child(6)){grid-template-columns:repeat(6,minmax(0,1fr))}
}
@media(max-width:40rem){
  header{padding-top:1.5rem}
  .overview,.overview:has(>div:nth-child(5)){grid-template-columns:repeat(2,minmax(0,1fr))}
  dd{font-size:1.4rem}th,td{padding:.4rem}.bars li{gap:.4rem}.bar-value{max-width:6rem}
  .cloud-words>li{font-size:min(var(--word-size),2rem)}
}
@media print{header,main,footer{max-width:none;padding:1rem 0}nav{display:none}.table-scroll{max-height:none;overflow:visible}.chart{break-inside:avoid}.column::details-content{content-visibility:visible}.column>summary{margin-bottom:1rem}}
`;
