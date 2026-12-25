'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {folderLinks}=require('./folder-links.js')
const r=String.raw
// Each expected entry is [replaced source, path, label]; path and label default to the source.
function check(text,...expected){
 const links=folderLinks(text)
 assert.deepEqual(links.map(link=>[text.slice(link.start,link.end),link.path,link.label]),
  expected.map(item=>{const [source,target=source,label=source]=[item].flat();return [source,target,label]}),text)
 let last=0
 for(const link of links){assert.ok(link.start>=last&&link.end>link.start,text);last=link.end}
}

test('Markdown links keep spaces, balanced parentheses and labels',()=>{
 check('Open [the folder](C:/Some Folder).',['[the folder](C:/Some Folder)','C:/Some Folder','the folder'])
 check('([x](C:/Apps (x86)/Tool (new)))',['[x](C:/Apps (x86)/Tool (new))','C:/Apps (x86)/Tool (new)','x'])
 check(r`[x](D:\Work\Some Folder\)`,[r`[x](D:\Work\Some Folder\)`,'D:\\Work\\Some Folder\\','x'])
 check('[x](<C:/Some Folder>)',['[x](<C:/Some Folder>)','C:/Some Folder','x'])
 check('[x](C:/Some Folder "A (title")',['[x](C:/Some Folder "A (title")','C:/Some Folder','x'])
 check('[x](C:/Some%20Folder)',['[x](C:/Some%20Folder)','C:/Some Folder','x'])
 check('[x](C:/100% Done)',['[x](C:/100% Done)','C:/100% Done','x'])
 check(r`[x](C:/Demo \(one\))`,[r`[x](C:/Demo \(one\))`,'C:/Demo (one)','x'])
 check('[`src [a]`](C:/src)',['[`src [a]`](C:/src)','C:/src','src [a]'])
 check(r`[C:\src\](C:/src)`,[r`[C:\src\](C:/src)`,'C:/src','C:\\src\\'])
 check('[](C:/src)',['[](C:/src)','C:/src','C:/src'])
 check('[a](C:/one) and [b](C:/two)',['[a](C:/one)','C:/one','a'],['[b](C:/two)','C:/two','b'])
 check('[x](file:///C:/Some%20Folder)',['[x](file:///C:/Some%20Folder)','C:/Some Folder','x'])
})

test('Markdown links elsewhere and images are left alone, including their labels',()=>{
 for(const target of ['https://example.test/C:/a','javascript:C:/a','//server/share','\\\\server\\share','file://server/C:/a','C:/a/app.js:12','a/b','C:a'])
  check(`[C:/label](${target}) then C:/after`,'C:/after')
 check('![shot](C:/images)')
 check('[x](C:/unfinished','C:/unfinished')
})

test('file URIs are decoded and strictly local',()=>{
 check('See file:///C:/Some%20Folder/sub.',['file:///C:/Some%20Folder/sub','C:/Some Folder/sub','C:/Some Folder/sub'])
 check('`file:///C:/A%23b`',['`file:///C:/A%23b`','C:/A#b','C:/A#b'])
 check('<file:///c:/a>',['file:///c:/a','c:/a','c:/a'])
 for(const uri of ['file://server/share','file://server/C:/a','file://C:/a','file:////server/share','file:///C:/a%2Fb','file:///C:/a%5Cb','file:///C:/a%00b','file:///C:/a%3Ab','file:///C:/a%zz','file:///C:/%2e%2e/b','file:///C:/a?q=C:/b','file:///C:/a#b','file:///C://server/a','view-source:file:///C:/a','file:C:/a'])check(uri)
})

test('Code spans and fences',()=>{
 check('Use `C:\\Some Folder\\` now',['`C:\\Some Folder\\`','C:\\Some Folder\\','C:\\Some Folder\\'])
 check('`` C:/a ``',['`` C:/a ``','C:/a','C:/a'])
 check('`cd C:/work` then `ls`','C:/work')
 check('`a` C:/work `b`','C:/work')
 check('```sh\ncd C:/one\nC:/two\n```\n[x](C:/three)','C:/one','C:/two',['[x](C:/three)','C:/three','x'])
 check('```\nC:/open [x](C:/two)','C:/open','C:/two')
 check('stray ` then C:/a','C:/a')
})

test('Plain paths preserve surrounding prose and punctuation',()=>{
 check(r`Saved to C:\work\demo.`,'C:\\work\\demo')
 check('(see C:/work/demo), C:/b! C:/c? C:/d: ok; C:/e…','C:/work/demo','C:/b','C:/c','C:/d','C:/e')
 check('C:/demo(1) and (C:/demo(2))','C:/demo(1)','C:/demo(2)')
 check('**C:/a** _C:/b_ [C:/c] | C:/d |','C:/a','C:/b','C:/c','C:/d')
 check('"C:/Some Folder", \'C:/Bob\'s Folder\' “C:/New Folder.”','C:/Some Folder',"C:/Bob's Folder",'C:/New Folder')
 check(r`C:\ and D:/`,'C:\\','D:/')
 check(r`C:\repo\.git v C:\app.v2`,'C:\\repo\\.git','C:\\app.v2')
 check(r`PATH=C:\a;C:\b,D:\c`,'C:\\a','C:\\b','D:\\c')
 check(r`{"cwd":"C:\\work\\demo"}`,['C:\\\\work\\\\demo','C:\\work\\demo'])
 check('C:/zażółć/日本\nD:/x\r\n','C:/zażółć/日本','D:/x')
})

test('Unquoted spaces continue only when a folder name is evident',()=>{
 check(r`In C:\Program Files (x86)\Demo App\bin now`,'C:\\Program Files (x86)\\Demo App\\bin')
 check('In C:/Program Files, yes','C:/Program Files')
 check(r`In C:\Demo\My Projects\App now`,'C:\\Demo\\My Projects\\App')
 check(r`C:\one and src\two`,'C:\\one')
 check(r`C:\one. Then Src\two`,'C:\\one')
 check(r`C:\one D:\two`,'C:\\one','D:\\two')
})

test('Remote, device, relative, URL and disguised paths are rejected',()=>{
 for(const text of [r`\\server\share`,r`\\server\C:\a`,r`\\?\C:\a`,r`\\.\C:\a`,'//?/C:/a','//./C:/a',r`\\?\UNC\server\share`,
  'https://example.test/C:/a','https://example.test/?p=C:/a','vscode://file/C:/a','javascript:C:/a','data:text/html,C:/a','user@host:C:/a','host:C:/a',
  'C:','C:a','C://server/a','C:/\\server','abC:/a','1C:/a','src/a','/mnt/c/a','C:/a/app.js:12','C:/a:stream',
  r`C:\a\..\b`,r`C:\a\..`,r`C:\...\b`,r`C:\NUL`,'C:/a/con.txt','C:/COM1/a',r`C:\Users\<name>\a`,'C:/a\u202eb'])check(text)
 for(const text of ['`C:/a/..`','`C:/NUL`','"C:/a/.."','[x](C:/a/../b)','[x](C:/AUX)','[x](C:/a\u202eb)'])check(text)
 for(const value of [undefined,null,7,{},''])assert.deepEqual(folderLinks(value),[])
})

test('Hostile input stays fast and the browser script exposes one function',()=>{
 const began=Date.now()
 for(const piece of ['[','](','[x](','`','` ``','<C:/ ','"C:/a ','a','C:\\A ','C:/','(',"'C:/a'b",'\n','C:/a)))'])folderLinks(piece.repeat(20000))
 check('C:/a'+')'.repeat(60000))
 assert.ok(Date.now()-began<5000,`${Date.now()-began}ms`)
 const page=vm.createContext({})
 const names=Object.keys(page)
 vm.runInContext(fs.readFileSync(path.join(__dirname,'folder-links.js'),'utf8'),page)
 assert.deepEqual(Object.keys(page).filter(name=>!names.includes(name)),['folderLinks'])
 assert.equal(page.folderLinks('C:/a')[0].path,'C:/a')
})
