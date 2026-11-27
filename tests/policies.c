#define main loadsphere_main
#include "../engine/balancer.c"
#undef main
#include <assert.h>
int main(void) {
    for(int i=0;i<3;i++) servers[i].healthy=1;
    service_ms[0]=100; service_ms[1]=400; service_ms[2]=150;
    servers[0].active=1;
    assert(choose(WEIGHTED)==2);
    servers[2].healthy=0;
    assert(choose(WEIGHTED)==0);
    assert(choose(ADAPTIVE)==1);
    servers[1].active=1;
    assert(choose(ADAPTIVE)==-1);
    Waiting low={1,100,0,NULL},high={2,300,2,&low};
    waiting=&high;
    assert(highest_priority(400)==&high);
    assert(highest_priority(2200)==&low);
    puts("PASS: predicted load, health exclusion, adaptive capacity, priority and aging");
    return 0;
}
