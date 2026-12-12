#ifndef LOADSPHERE_HTTP_H
#define LOADSPHERE_HTTP_H
#include <winsock2.h>
#include <windows.h>
#include <process.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

typedef struct { char method[12], path[512], body[2048]; } Request;
static int send_all(SOCKET s,const char *data,int size) {
    while(size>0) {
        int n=send(s,data,size,0);
        if(n<=0) return 0;
        data+=n; size-=n;
    }
    return 1;
}
static void reply(SOCKET s,int status,const char *type,const char *data,int size) {
    char head[256];
    const char *reason=status==200?"OK":status==503?"Service Unavailable":status==502?"Bad Gateway":status==404?"Not Found":"Bad Request";
    int n=snprintf(head,sizeof head,"HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",status,reason,type,size);
    if(send_all(s,head,n)) send_all(s,data,size);
}
static void json(SOCKET s,int status,const char *data) { reply(s,status,"application/json",data,(int)strlen(data)); }
static void limits(SOCKET s) {
    DWORD timeout=4000;
    setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,(char*)&timeout,sizeof timeout);
    setsockopt(s,SOL_SOCKET,SO_SNDTIMEO,(char*)&timeout,sizeof timeout);
}
static int read_request(SOCKET s, Request *r) {
    char buf[8192],*end=NULL; int used=0;
    while(used<(int)sizeof(buf)-1 && !end) {
        int n=recv(s,buf+used,sizeof(buf)-1-used,0);
        if(n<=0) return 0;
        used+=n; buf[used]=0; end=strstr(buf,"\r\n\r\n");
    }
    if(!end || sscanf(buf,"%11s %511s",r->method,r->path)!=2) return 0;
    char *body=end+4; int length=0;
    for(char *line=strstr(buf,"\r\n");line && line<end;) {
        line+=2; char *next=strstr(line,"\r\n"); if(!next) return 0;
        if(!_strnicmp(line,"Content-Length:",15)) {
            char *tail; long v=strtol(line+15,&tail,10);
            if(tail!=next || v<0 || v>=(long)sizeof r->body) return 0;
            length=(int)v;
        }
        line=next;
    }
    int have=used-(int)(body-buf); if(have>length) have=length;
    memcpy(r->body,body,have);
    while(have<length) {
        int n=recv(s,r->body+have,length-have,0); if(n<=0) return 0;
        have+=n;
    }
    r->body[length]=0; return 1;
}
static struct sockaddr_in local(int port) {
    struct sockaddr_in a={0}; a.sin_family=AF_INET; a.sin_port=htons((unsigned short)port);
    a.sin_addr.s_addr=htonl(INADDR_LOOPBACK); return a;
}
static void handle(SOCKET s,Request *r);
static unsigned __stdcall worker(void *arg) {
    SOCKET s=(SOCKET)(UINT_PTR)arg; Request r={0}; limits(s);
    if(read_request(s,&r)) handle(s,&r); else json(s,400,"{\"error\":\"Invalid request\"}");
    closesocket(s); return 0;
}
static int serve(int port) {
    SOCKET listener=socket(AF_INET,SOCK_STREAM,0); struct sockaddr_in addr=local(port);
    if(bind(listener,(struct sockaddr*)&addr,sizeof addr) || listen(listener,SOMAXCONN)) {
        fprintf(stderr,"Cannot listen on port %d (Winsock %d)\n",port,WSAGetLastError()); return 1;
    }
    printf("Listening on http://127.0.0.1:%d\n",port); fflush(stdout);
    for(;;) {
        SOCKET s=accept(listener,NULL,NULL); if(s==INVALID_SOCKET) break;
        HANDLE thread=(HANDLE)_beginthreadex(NULL,0,worker,(void*)(UINT_PTR)s,0,NULL);
        if(thread) CloseHandle(thread); else closesocket(s);
    }
    return 1;
}
#endif
