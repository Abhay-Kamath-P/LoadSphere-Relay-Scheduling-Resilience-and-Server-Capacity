#include "http.h"

#define LOG_SIZE 100
typedef struct { int healthy, misses, active; unsigned done, errors; double elapsed; } Server;
typedef struct { unsigned id; int node, code; DWORD duration, tick; } Event;
static int first_port=9001;
static Server servers[3];
static Event events[LOG_SIZE];
static unsigned written, issued, per_second[60];
static DWORD seconds[60], clock_start;
enum Policy { ROUND_ROBIN, LEAST_CONNECTIONS, WEIGHTED, ADAPTIVE };
static const char *policy_names[]={"round_robin","least_connections","weighted_least_load","adaptive_priority"};
static enum Policy policy;
static int cursor;
static double service_ms[3]={100,100,100};
typedef struct Waiting {
    unsigned id;
    DWORD arrival;
    int priority;
    struct Waiting *next;
} Waiting;
static Waiting *waiting;
static unsigned dispatch_count;
typedef struct { unsigned id; int node; } Dispatch;
static Dispatch dispatches[LOG_SIZE];
static CRITICAL_SECTION lock;

/* Demo upstreams send small, connection-delimited HTTP responses. */
static int upstream(int node,const char *path,char *response,int capacity,int *length) {
    SOCKET s=socket(AF_INET,SOCK_STREAM,0);
    if(s==INVALID_SOCKET) return 502;
    limits(s); struct sockaddr_in addr=local(first_port+node);
    char request[768]; int used=0,code=502;
    int n=snprintf(request,sizeof request,"GET %s HTTP/1.1\r\nHost: localhost:%d\r\nConnection: close\r\n\r\n",path,first_port+node);
    if(!connect(s,(struct sockaddr*)&addr,sizeof addr) && send_all(s,request,n)) {
        while(used<capacity-1 && (n=recv(s,response+used,capacity-1-used,0))>0) used+=n;
        response[used]=0;
        if(n==0 && strstr(response,"\r\n\r\n") && sscanf(response,"HTTP/1.1 %d",&code)==1) *length=used;
        else code=502;
    }
    closesocket(s); return code;
}
static unsigned __stdcall monitor(void *arg) {
    (void)arg;
    for(;;) {
        for(int i=0;i<3;i++) {
            char response[512]; int n=0,ok=upstream(i,"/health",response,sizeof response,&n)==200;
            EnterCriticalSection(&lock);
            if(ok) { servers[i].healthy=1; servers[i].misses=0; }
            else if(++servers[i].misses>=2) servers[i].healthy=0;
            LeaveCriticalSection(&lock);
        }
        Sleep(700);
    }
    return 0;
}
static int effective(const Waiting *job,DWORD now) {
    unsigned rank=job->priority+(now-job->arrival)/1000;
    return rank>2?2:(int)rank;
}
static Waiting *highest_priority(DWORD now) {
    Waiting *best=NULL;
    for(Waiting *j=waiting;j;j=j->next) {
        if(!best || effective(j,now)>effective(best,now) ||
           (effective(j,now)==effective(best,now) && j->id<best->id)) best=j;
    }
    return best;
}
static int choose(enum Policy mode) {
    int best=-1;
    double best_score=0;
    for(int step=0;step<3;step++) {
        int i=(cursor+step)%3;
        if(!servers[i].healthy) continue;
        if(mode==ROUND_ROBIN) return i;
        if(mode==ADAPTIVE && servers[i].active) continue;
        double score=mode==LEAST_CONNECTIONS ? servers[i].active : (1+servers[i].active)*service_ms[i];
        if(best<0 || score<best_score) { best=i; best_score=score; }
    }
    return best;
}
static void proxy(SOCKET s,const char *path,int priority) {
    DWORD start=GetTickCount();
    EnterCriticalSection(&lock);
    unsigned id=++issued;
    enum Policy mode=policy;
    int selected;
    if(mode==ADAPTIVE) {
        Waiting job={id,start,priority,waiting};
        waiting=&job;
        for(;;) {
            selected=choose(mode);
            if(selected>=0 && highest_priority(GetTickCount())==&job) break;
            selected=-1;
            if(!(servers[0].healthy || servers[1].healthy || servers[2].healthy)) break;
            LeaveCriticalSection(&lock);
            Sleep(15);
            EnterCriticalSection(&lock);
        }
        Waiting **link=&waiting;
        while(*link!=&job) link=&(*link)->next;
        *link=job.next;
    } else selected=choose(mode);
    if(selected>=0) {
        servers[selected].active++; cursor=(selected+1)%3;
        dispatches[dispatch_count++%LOG_SIZE]=(Dispatch){id,selected};
    }
    LeaveCriticalSection(&lock);
    DWORD sent=GetTickCount();
    char response[8192]; int length=0;
    int code=selected<0?503:upstream(selected,path,response,sizeof response,&length);
    DWORD now=GetTickCount(),duration=now-start;
    EnterCriticalSection(&lock);
    if(selected>=0) {
        if(code==200) service_ms[selected]=0.7*service_ms[selected]+0.3*(1+now-sent);
        Server *p=&servers[selected]; p->active--; p->done++; p->errors+=(code>=400); p->elapsed+=duration;
    }
    DWORD sec=(now-clock_start)/1000; unsigned slot=sec%60;
    if(seconds[slot]!=sec) { seconds[slot]=sec; per_second[slot]=0; }
    per_second[slot]++;
    events[written++%LOG_SIZE]=(Event){id,selected,code,duration,now};
    LeaveCriticalSection(&lock);
    if(length) send_all(s,response,length);
    else json(s,code,selected<0?"{\"error\":\"No healthy servers\"}":"{\"error\":\"Upstream unavailable\"}");
}
static void status_api(SOCKET s) {
    char out[12288]; DWORD sec=(GetTickCount()-clock_start)/1000;
    EnterCriticalSection(&lock);
    unsigned completed=0;
    double latency=0;
    for(int i=0;i<3;i++) {
        completed+=servers[i].done;
        latency+=servers[i].elapsed;
    }
    int pos=snprintf(out,sizeof out,"{\"algorithm\":\"%s\",\"total\":%u,\"meanMs\":%.0f,\"servers\":[",policy_names[policy],issued,completed?latency/completed:0);
    for(int i=0;i<3;i++) {
        Server p=servers[i];
        pos+=sprintf(out+pos,"%s{\"id\":\"%c\",\"port\":%d,\"healthy\":%s,\"active\":%d,\"completed\":%u,\"errors\":%u,\"avgMs\":%.1f}",i?",":"","ABC"[i],first_port+i,p.healthy?"true":"false",p.active,p.done,p.errors,p.done?p.elapsed/p.done:0);
    }
    pos+=sprintf(out+pos,"],\"history\":[");
    for(int i=59;i>=0;i--) {
        DWORD t=sec-i-1; unsigned value=(sec>(DWORD)i && seconds[t%60]==t)?per_second[t%60]:0;
        pos+=sprintf(out+pos,"%s%u",i==59?"":",",value);
    }
    pos+=sprintf(out+pos,"],\"dispatches\":[");
    unsigned first=dispatch_count>LOG_SIZE?dispatch_count-LOG_SIZE:0;
    for(unsigned i=first;i<dispatch_count;i++) {
        Dispatch d=dispatches[i%LOG_SIZE];
        pos+=sprintf(out+pos,"%s{\"seq\":%u,\"id\":%u,\"server\":\"%c\"}",i==first?"":",",i+1,d.id,"ABC"[d.node]);
    }
    strcpy(out+pos,"]}"); LeaveCriticalSection(&lock); json(s,200,out);
}
static void log_api(SOCKET s,int limit) {
    char out[16384]="["; int pos=1;
    EnterCriticalSection(&lock);
    for(int i=0;i<limit && (unsigned)i<written;i++) {
        Event e=events[(written-1-i)%LOG_SIZE];
        pos+=sprintf(out+pos,"%s{\"id\":%u,\"server\":\"%c\",\"status\":%d,\"durationMs\":%lu}",i?",":"",e.id,e.node<0?'-':"ABC"[e.node],e.code,(unsigned long)e.duration);
    }
    LeaveCriticalSection(&lock); strcpy(out+pos,"]"); json(s,200,out);
}
static void asset(SOCKET s,const char *path) {
    char file[600]; const char *type="text/html";
    if(!strcmp(path,"/") || !strcmp(path,"/dashboard")) strcpy(file,"dist/index.html");
    else {
        if(strncmp(path,"/assets/",8) || strspn(path+8,"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.")!=strlen(path+8) || strstr(path,"..")) { json(s,404,"{}"); return; }
        snprintf(file,sizeof file,"dist%s",path);
        const char *ext=strrchr(path,'.');
        type=ext && !strcmp(ext,".css")?"text/css":ext && !strcmp(ext,".woff2")?"font/woff2":"text/javascript";
    }
    FILE *f=fopen(file,"rb"); if(!f) {json(s,404,"{\"error\":\"Asset missing\"}"); return;}
    fseek(f,0,SEEK_END); long size=ftell(f); rewind(f);
    char *data=size>0?malloc(size):NULL;
    if(data && fread(data,1,size,f)==(size_t)size) reply(s,200,type,data,size); else json(s,503,"{}");
    free(data); fclose(f);
}
#include "simulation.h"
static void handle(SOCKET s,Request *r) {
    if(!strcmp(r->method,"PUT") && (!strcmp(r->path,"/api/simulate") || !strcmp(r->path,"/api/benchmark"))) {
        simulation_api(s,r);
        return;
    }
    if(!strcmp(r->method,"PUT") && !strcmp(r->path,"/api/algorithm")) {
        char name[32]={0}; int consumed=0;
        sscanf(r->body," { \"algorithm\" : \"%31[a-z_]\" } %n",name,&consumed);
        int value=0;
        while(value<=ADAPTIVE && strcmp(name,policy_names[value])) value++;
        if(!consumed || r->body[consumed] || value>ADAPTIVE) {
            json(s,400,"{\"error\":\"Unknown algorithm\"}"); return;
        }
        EnterCriticalSection(&lock); policy=(enum Policy)value; LeaveCriticalSection(&lock); json(s,200,"{\"ok\":true}"); return;
    }
    if(strcmp(r->method,"GET")) {json(s,400,"{}");return;}
    if(!strcmp(r->path,"/api/status")) status_api(s);
    else if(!strcmp(r->path,"/api/requests")) log_api(s,25);
    else if(!strncmp(r->path,"/api/requests?limit=",20)) {
        char *end; long n=strtol(r->path+20,&end,10);
        if(*end || n<1 || n>LOG_SIZE) json(s,400,"{}"); else log_api(s,(int)n);
    }
    else if(!strncmp(r->path,"/proxy/",7)) {
        int priority=1;
        if(!strncmp(r->path,"/proxy/work?priority=",21)) {
            const char *level=r->path+21;
            if(!strcmp(level,"high")) priority=2;
            else if(!strcmp(level,"low")) priority=0;
            else if(strcmp(level,"normal")) {json(s,400,"{}");return;}
            proxy(s,"/work",priority);
        } else proxy(s,r->path+6,priority);
    }
    else asset(s,r->path);
}
int main(int argc,char **argv) {
    int port=8080;
    if(argc==3) { port=atoi(argv[1]); first_port=atoi(argv[2]); }
    else if(argc!=1) return 1;
    if(port<1 || port>65535 || first_port<1 || first_port>65533) return 1;
    WSADATA w; if(WSAStartup(MAKEWORD(2,2),&w)) return 1;
    InitializeCriticalSection(&lock); clock_start=GetTickCount();
    HANDLE thread=(HANDLE)_beginthreadex(NULL,0,monitor,NULL,0,NULL);
    if(!thread) return 1;
    CloseHandle(thread); return serve(port);
}

