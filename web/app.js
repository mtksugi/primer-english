import {app,esc,request,heading,back,button} from './view.js';
import {library,showLibrary} from './library.js';
let generation=0;
async function route() {
  const current=++generation;
  const [,area,id]=location.hash.slice(1).split('/');
  app.innerHTML='<p role="status">読み込み中…</p>';
  try {
    if (!area) {
      const data=await request('shows');
      if(current===generation) library(data);
    } else if(area==='shows') {
      const data=await request('shows/'+encodeURIComponent(id));
      if(current===generation) showLibrary(data,route);
    } else if(area==='episodes') {
      const data=await request('episodes/'+encodeURIComponent(id));
      if(current===generation) app.innerHTML=back('shows/'+data.episode.show_id,data.episode.show_title)+heading(data.episode.title,data.episode.description,true);
    } else throw new Error('ページが見つかりません。');
    if(current===generation) document.title=(app.querySelector('h1')?.textContent || '番組')+' · Primer English';
  } catch(error) {
    if(current!==generation)return;
    app.innerHTML=back('','番組ライブラリ')+'<p role="alert">'+esc(error.message)+'</p>'+button('retry','再読み込み');
    app.querySelector('#retry').onclick=route;
  }
}
window.addEventListener('hashchange',()=>{route();window.scrollTo(0,0);app.focus({preventScroll:true});});
route();
