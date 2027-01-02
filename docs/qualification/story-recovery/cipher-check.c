/* Checks the Story store's encryption rules with the SQLCipher source that ships in the app.
 * macOS, from travel-buddy-standalone. This is not a device test.
 *
 *   O=node_modules/@op-engineering/op-sqlite/cpp/sqlcipher
 *   cc -O1 -w -DSQLITE_HAS_CODEC -DSQLITE_TEMP_STORE=3 -DSQLCIPHER_CRYPTO_CC \
 *     -DSQLITE_EXTRA_INIT=sqlcipher_extra_init -DSQLITE_EXTRA_SHUTDOWN=sqlcipher_extra_shutdown \
 *     -I$O ../docs/qualification/story-recovery/cipher-check.c $O/sqlite3.c \
 *     -framework Security -framework CoreFoundation -o "$TMPDIR/cipher-check" && (cd "$TMPDIR" && ./cipher-check)
 */
#include "sqlite3.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int cb(void*o,int n,char**v,char**c){ strncpy(o,v[0]?v[0]:"",4000); return 0; }
static char out[4001];
/* As op-sqlite opens it, and as storyCheckStore.ts proves the key. */
static sqlite3* o(const char*f,const char*k,int*ok){ sqlite3*d; sqlite3_open_v2(f,&d,SQLITE_OPEN_FULLMUTEX|SQLITE_OPEN_READWRITE|SQLITE_OPEN_CREATE,0);
 sqlite3_key_v2(d,"main",k,(int)strlen(k)); *ok=sqlite3_exec(d,"SELECT count(*) AS n FROM sqlite_master",cb,out,0); return d; }
static long size(const char*f){ FILE*h=fopen(f,"rb"); if(!h)return -1; fseek(h,0,SEEK_END); long n=ftell(h); fclose(h); return n; }
static int has(const char*f,const char*s){ FILE*h=fopen(f,"rb"); if(!h)return 0; char*b=malloc(1<<20); size_t n=fread(b,1,1<<20,h); fclose(h); size_t m=strlen(s); for(size_t i=0;i+m<=n;i++) if(!memcmp(b+i,s,m)){free(b);return 1;} free(b); return 0; }
#define T(name,c) do{ int r=(c); printf("%s %s\n",r?"pass":"FAIL",name); bad|=!r; }while(0)
int main(){ int ok,bad=0; const char*f="story.db"; char cap[3001]=""; for(int i=0;i<1000;i++) strcat(cap,"\xE6\x97\x85"); remove(f);
 sqlite3*d=o(f,"no key saved",&ok); sqlite3_exec(d,"PRAGMA cipher_version",cb,out,0); printf("cipher %s\n",out); T("a new database accepts the placeholder",ok==0); sqlite3_close(d); T("the placeholder writes nothing",size(f)<=0);
 d=o(f,"the-real-key-0123456789-0123456789-01",&ok); T("the real key is then accepted",ok==0);
 sqlite3_exec(d,"PRAGMA secure_delete = ON",0,0,0); T("create",!sqlite3_exec(d,"CREATE TABLE IF NOT EXISTS story_checks (trip TEXT PRIMARY KEY, value TEXT NOT NULL)",0,0,0));
 char*q=sqlite3_mprintf("INSERT OR REPLACE INTO story_checks (trip, value) VALUES ('synthetic-trip', %Q)",cap); T("insert",!sqlite3_exec(d,q,0,0,0)); sqlite3_close(d);
 T("caption, table and trip are not readable in the file",size(f)>0&&!has(f,"\xE6\x97\x85\xE6\x97\x85")&&!has(f,"story_checks")&&!has(f,"synthetic-trip")&&!has(f,"SQLite format"));
 long n=size(f); d=o(f,"no key saved",&ok); printf("placeholder on existing: %d %s\n",ok,sqlite3_errmsg(d)); T("the placeholder is refused once content exists",ok!=0); sqlite3_close(d);
 d=o(f,"another-key-0123456789-0123456789-0123",&ok); T("another key is refused",ok!=0);
 T("another key cannot create or replace the table",sqlite3_exec(d,"CREATE TABLE IF NOT EXISTS story_checks (trip TEXT PRIMARY KEY, value TEXT NOT NULL)",0,0,0)!=0); sqlite3_close(d); T("refused attempts leave the file unchanged in size",size(f)==n);
 d=o(f,"the-real-key-0123456789-0123456789-01",&ok); out[0]=0; sqlite3_exec(d,"SELECT value FROM story_checks",cb,out,0); T("all 1000 characters return with the real key",ok==0&&!strcmp(out,cap));
 sqlite3_exec(d,"DELETE FROM story_checks",0,0,0); sqlite3_close(d);
 FILE*h=fopen(f,"r+b"); fseek(h,100,SEEK_SET); fputs("damaged",h); fclose(h); d=o(f,"the-real-key-0123456789-0123456789-01",&ok); T("a damaged file is an error, not an empty database",ok!=0); sqlite3_close(d); return bad; }
