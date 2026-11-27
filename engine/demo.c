#include "http.h"
static char id;
static int delay_ms;
static void handle(SOCKET s,Request *r) {
    if(strcmp(r->method,"GET")) { json(s,400,"{}"); return; }
    if(!strcmp(r->path,"/health")) { json(s,200,"{\"healthy\":true}"); return; }
    if(strcmp(r->path,"/work")) { json(s,404,"{\"error\":\"Unknown route\"}"); return; }
    Sleep(delay_ms);
    char body[64]; snprintf(body,sizeof body,"{\"server\":\"%c\",\"delayMs\":%d}",id,delay_ms);
    json(s,200,body);
}
int main(int argc,char **argv) {
    WSADATA w;
    if((argc!=3 && argc!=4) || strlen(argv[1])!=1 || *argv[1]<'A' || *argv[1]>'C') return 1;
    id=*argv[1]; delay_ms=atoi(argv[2]); if(delay_ms<0 || delay_ms>3000) return 1;
    if(WSAStartup(MAKEWORD(2,2),&w)) return 1;
    int port=argc==4?atoi(argv[3]):9001+id-'A';
    return port>0 && port<=65535 ? serve(port) : 1;
}

