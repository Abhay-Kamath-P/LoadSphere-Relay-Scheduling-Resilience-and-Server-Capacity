#ifndef LOADSPHERE_SIMULATION_H
#define LOADSPHERE_SIMULATION_H
#include <stdarg.h>

// One independent experiment per HTTP worker. All times are discrete ticks.
typedef struct {
    int arrival, work, remaining, priority, server, start, finish, service, order;
} SimJob;
typedef struct {
    int state, speed, running, busy, completed;
} SimNode;
typedef struct {
    int mode, count, nodes, pattern, work, priority, seed, standby, threshold, scaling;
    int speed[8], changes[64][3], changeCount;
} Config;
typedef struct {
    char *data;
    size_t size, used;
    int failed;
} Output;

static void emit(Output *out,const char *fmt,...) {
    if(out->failed) return;
    va_list args;
    va_start(args,fmt);
    int n=vsnprintf(out->data+out->used,out->size-out->used,fmt,args);
    va_end(args);
    if(n<0 || (size_t)n>=out->size-out->used) {out->failed=1;return;}
    out->used+=n;
}

// Input is a JSON array of nonnegative integers. Reject incomplete or extra fields.
static int numbers(const char *s,int *values,int limit) {
    int count=0;
    while(isspace((unsigned char)*s)) s++;
    if(*s++!='[') return 0;
    while(count<limit) {
        char *end;
        while(isspace((unsigned char)*s)) s++;
        if(!isdigit((unsigned char)*s)) return 0;
        long value=strtol(s,&end,10);
        if(value>1000000) return 0;
        values[count++]=(int)value;
        while(isspace((unsigned char)*end)) end++;
        if(*end==']') {
            end++;
            while(isspace((unsigned char)*end)) end++;
            return *end?0:count;
        }
        if(*end!=',') return 0;
        s=end+1;
    }
    return 0;
}

static int config(Config *c,int *v,int len) {
    if(len<18 || (len-18)%3) return 0;
    c->mode=v[0]; c->count=v[1]; c->nodes=v[2]; c->pattern=v[3];
    c->work=v[4]; c->priority=v[5]; c->seed=v[6]; c->standby=v[7];
    c->threshold=v[8]; c->scaling=v[9];
    if(c->mode>3 || !c->count || c->count>100 || !c->nodes || c->nodes>8 ||
       c->pattern>3 || c->work>12 || c->priority>3 || c->standby>=c->nodes ||
       !c->threshold || c->threshold>100 || c->scaling>1) return 0;
    for(int i=0;i<8;i++) {
        if(!v[10+i] || v[10+i]>16) return 0;
        c->speed[i]=v[10+i];
    }
    c->changeCount=(len-18)/3;
    for(int i=0;i<c->changeCount;i++) {
        int *change=v+18+i*3;
        if(change[0]>1500 || change[1]>=c->nodes || change[2]>1) return 0;
        memcpy(c->changes[i],change,3*sizeof(int));
    }
    return 1;
}

static unsigned sample(unsigned *seed) {
    *seed=*seed*1664525u+1013904223u;
    return *seed>>8;
}
static int rank_job(SimJob j,int tick) {
    int rank=j.priority+(tick-j.arrival-j.service)/4;
    return rank>2?2:rank;
}
static int earlier(SimJob a,SimJob b,int mode,int tick) {
    if(mode==ADAPTIVE && rank_job(a,tick)!=rank_job(b,tick))
        return rank_job(a,tick)>rank_job(b,tick);
    return a.order<b.order;
}
static int queue_for(SimJob *jobs,int count,int server,int running,int mode,int tick,int *queue) {
    int size=0;
    for(int i=0;i<count;i++) {
        if(jobs[i].server!=server || i==running || !jobs[i].remaining) continue;
        int k=size++;
        while(k && earlier(jobs[i],jobs[queue[k-1]],mode,tick)) {
            queue[k]=queue[k-1]; k--;
        }
        queue[k]=i;
    }
    return size;
}
static int route(Config *c,SimNode *nodes,SimJob *jobs,int id,int cursor,int tick,int *score) {
    int best=-1;
    for(int step=0;step<c->nodes;step++) {
        int s=(cursor+step)%c->nodes;
        if(nodes[s].state) continue;
        int cost=0;
        for(int i=0;i<c->count;i++) {
            SimJob j=jobs[i];
            if(j.server!=s || !j.remaining) continue;
            if(c->mode==ADAPTIVE && nodes[s].running!=i && rank_job(j,tick)<rank_job(jobs[id],tick)) continue;
            cost+=c->mode==LEAST_CONNECTIONS?1:j.remaining;
        }
        if(c->mode>=WEIGHTED) cost=(cost+jobs[id].remaining)*100/nodes[s].speed;
        if(best<0 || cost<*score) {best=s; *score=cost;}
        if(c->mode==ROUND_ROBIN) break;
    }
    return best;
}
static int compare_int(const void *a,const void *b) {
    return *(const int*)a-*(const int*)b;
}
static void simulate(Output *out,Config *c) {
    SimJob jobs[100]={0};
    SimNode nodes[8]={0};
    unsigned seed=c->seed;
    int base=c->nodes-c->standby, cursor=0, order=0, done=0, peak=0, moves=0, outage=0;
    int idle=0, elapsed=0, turn[100]={0}, totalWait=0, totalTurn=0;
    emit(out,"{\"jobs\":[");
    for(int i=0;i<c->count;i++) {
        SimJob *j=jobs+i;
        j->arrival=c->pattern==0?0:c->pattern==1?i:c->pattern==2?(int)(sample(&seed)%(c->count/2+1)):i/5*6;
        j->work=j->remaining=c->work?c->work:1+(int)(sample(&seed)%12);
        j->priority=c->priority==3?(int)(sample(&seed)%3):c->priority;
        j->server=j->start=j->finish=-1;
        emit(out,"%s[%d,%d,%d]",i?",":"",j->arrival,j->work,j->priority);
    }
    for(int s=0;s<c->nodes;s++) nodes[s]=(SimNode){s>=base,c->speed[s],-1,0,0};
    emit(out,"],\"frames\":[");
    for(int tick=-1;tick<2800 && done<c->count && !out->failed;tick++) {
        int waitingCount=0, processed=0, down=0, active=0, future=0;
        emit(out,"%s{\"tick\":%d,\"events\":[",tick<0?"":",",tick+1);
        int emitted=0;
#define EVENT(kind,id,node,amount) emit(out,"%s[\"%s\",%d,%d,%d]",emitted++?",":"",kind,(id)+1,(node)+1,amount)
        for(int k=0;k<c->changeCount;k++) {
            int *change=c->changes[k], s=change[1];
            if(change[0]>tick) future=1;
            if(change[0]!=tick) continue;
            nodes[s].state=change[2]?2:0;
            EVENT(change[2]?"fail":"recover",-1,s,0);
            if(change[2]) {
                nodes[s].running=-1;
                for(int i=0;i<c->count;i++) if(jobs[i].server==s && jobs[i].remaining) {
                    jobs[i].server=-1; moves++;
                    EVENT("redistribute",i,s,jobs[i].remaining);
                }
            }
        }
        int backlog=0;
        for(int i=0;i<c->count;i++) {
            if(jobs[i].arrival==tick) {EVENT("arrival",i,-1,jobs[i].work);}
            if(jobs[i].arrival<=tick && jobs[i].remaining) backlog++;
        }
        for(int s=0;s<c->nodes;s++) {
            if(!nodes[s].state) active++;
            if(nodes[s].state==2) down++;
        }
        if(down) outage++;
        idle=backlog<active?idle+1:0;
        if(c->scaling && backlog && (!active || backlog>=active+c->threshold)) {
            for(int s=base;s<c->nodes;s++) if(nodes[s].state==1) {
                nodes[s].state=0; active++; EVENT("scale_up",-1,s,0); break;
            }
        } else if(c->scaling && idle>=3 && active>1) {
            for(int s=c->nodes-1;s>=base;s--) {
                int q[100];
                if(!nodes[s].state && !queue_for(jobs,c->count,s,-1,0,tick,q)) {
                    nodes[s].state=1; active--; EVENT("scale_down",-1,s,0); break;
                }
            }
        }
        for(int i=0;i<c->count;i++) {
            SimJob *j=jobs+i;
            if(j->arrival>tick || !j->remaining || j->server>=0) continue;
            int score=0;
            int s=route(c,nodes,jobs,i,cursor,tick,&score);
            if(s<0) continue;
            cursor=(s+1)%c->nodes;
            j->server=s; j->order=++order;
            EVENT("assign",i,s,score);
        }
        int queues[8][100], lengths[8], busy[8]={0};
        for(int s=0;s<c->nodes;s++) {
            SimNode *n=nodes+s;
            int *q=queues[s];
            int size=queue_for(jobs,c->count,s,n->running,c->mode,tick,q);
            if(n->running<0 && size) {
                n->running=q[0];
                memmove(q,q+1,(--size)*sizeof(int));
                if(jobs[n->running].start<0) jobs[n->running].start=tick;
                EVENT("start",n->running,s,0);
            }
            lengths[s]=size;
            if(size>peak) peak=size;
            if(n->running<0) continue;
            SimJob *j=jobs+n->running;
            n->busy++; busy[s]=1; j->service++;
            j->remaining=j->remaining>n->speed?j->remaining-n->speed:0;
            EVENT("process",n->running,s,j->remaining);
            if(!j->remaining) {
                j->finish=tick+1; n->completed++; processed++;
                turn[done++]=j->finish-j->arrival;
                totalTurn+=j->finish-j->arrival;
                totalWait+=j->finish-j->arrival-j->service;
                EVENT("complete",n->running,s,0);
                n->running=-1;
            }
        }
#undef EVENT
        emit(out,"],\"nodes\":[");
        for(int s=0;s<c->nodes;s++) {
            SimNode n=nodes[s];
            int left=n.running<0?0:jobs[n.running].remaining;
            emit(out,"%s{\"id\":%d,\"capacity\":%d,\"state\":%d,\"running\":%d,\"queue\":[",s?",":"",s+1,n.speed,n.state,n.running+1);
            for(int k=0;k<lengths[s];k++) {
                int i=queues[s][k]; left+=jobs[i].remaining;
                emit(out,"%s%d",k?",":"",i+1);
            }
            emit(out,"],\"backlog_work\":%d,\"busy\":%d,\"completed\":%d}",left,busy[s],n.completed);
        }
        for(int i=0;i<c->count;i++) if(jobs[i].arrival<=tick && jobs[i].remaining &&
            (jobs[i].server<0 || nodes[jobs[i].server].running!=i)) waitingCount++;
        emit(out,"],\"done\":%d,\"waiting\":%d,\"throughput\":%d}",done,waitingCount,processed);
        elapsed=tick+1;
        if(!active && !future && !c->scaling) break;
        if(!active && !future && down==c->nodes) break;
    }
    qsort(turn,done,sizeof(int),compare_int);
    emit(out,"],\"metrics\":{\"elapsed\":%d,\"done\":%d,\"wait\":%.2f,\"turn\":%.2f,\"p95\":%d,\"rate\":%.3f,\"peak\":%d,\"moves\":%d,\"outage\":%d},\"results\":[",
        elapsed,done,done?(double)totalWait/done:0,done?(double)totalTurn/done:0,done?turn[(95*done-1)/100]:0,elapsed?(double)done/elapsed:0,peak,moves,outage);
    for(int i=0;i<c->count;i++) {
        SimJob j=jobs[i];
        emit(out,"%s[%d,%d,%d,%d]",i?",":"",j.start,j.finish,j.service,j.server+1);
    }
    emit(out,"],\"distribution\":[");
    for(int i=0;i<c->count;i++) {
        SimJob j=jobs[i];
        if(j.finish<0) emit(out,"%snull",i?",":"");
        else emit(out,"%s[%d,%d]",i?",":"",j.finish-j.arrival-j.service,j.finish-j.arrival);
    }
    emit(out,"],\"utilization\":[");
    for(int s=0;s<c->nodes;s++) emit(out,"%s%.1f",s?",":"",elapsed?100.0*nodes[s].busy/elapsed:0);
    emit(out,"]}");
}

// Twenty ticks of fixed-size arrivals, then drain to measure every deadline.
static void benchmark(Output *out,int speed,int work,int limit) {
    emit(out,"[");
    for(int rate=1;rate<=limit;rate++) {
        int cohort=20*rate, misses=0, prior=0, final=0;
        int latencies[640];
        for(int i=0;i<cohort;i++) {
            latencies[i]=rate*work<=speed?1:((i+1)*work+speed-1)/speed-i/rate;
            if(latencies[i]>10) misses++;
        }
        for(int t=1;t<=20;t++) {
            int pending=rate*work<=speed?0:t*rate-t*speed/work;
            if(t>10) final+=pending; else prior+=pending;
        }
        qsort(latencies,cohort,sizeof(int),compare_int);
        int p95=latencies[(95*cohort-1)/100];
        emit(out,"%s{\"rate\":%d,\"p95\":%d,\"misses\":%d,\"growth\":%.1f,\"pass\":%s}",rate>1?",":"",rate,p95,misses,(final-prior)/10.0,
            p95<=10 && misses*100<=cohort && final<=prior+10?"true":"false");
    }
    emit(out,"]");
}
static void simulation_api(SOCKET sock,Request *r) {
    int values[210];
    int len=numbers(r->body,values,210);
    Config c={0};
    int sweep=!strcmp(r->path,"/api/benchmark");
    if(sweep ? (len!=3 || !values[0] || values[0]>16 || !values[1] || values[1]>16 || !values[2] || values[2]>32) : !config(&c,values,len)) {
        json(sock,400,"{\"error\":\"Invalid experiment\"}"); return;
    }
    Output out={0};
    out.size=sweep?8192:8*1024*1024;
    out.data=malloc(out.size);
    if(!out.data) {json(sock,503,"{}");return;}
    if(sweep) benchmark(&out,values[0],values[1],values[2]);
    else simulate(&out,&c);
    if(out.failed) json(sock,503,"{}"); else json(sock,200,out.data);
    free(out.data);
}
#endif
