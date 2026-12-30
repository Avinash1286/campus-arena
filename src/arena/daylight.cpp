// Offline diffuse light probes for the fixed afternoon sun. No runtime dependencies.
// Build a SAH BVH, trace a Fibonacci sphere per probe, and separately record sky,
// sunlit colour bleed and nearby occlusion. RGB is linear irradiance, A is sky.
// Input is native float32 triangles with linear RGB. Output is a float32 volume.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <limits>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using namespace std;
struct Vec {
    float x,y,z;
    Vec operator+(Vec b)const{return {x+b.x,y+b.y,z+b.z};}
    Vec operator-(Vec b)const{return {x-b.x,y-b.y,z-b.z};}
    Vec operator*(float b)const{return {x*b,y*b,z*b};}
    float operator[](int i)const{return i==0?x:i==1?y:z;}
};
static Vec lo(Vec a,Vec b){return {min(a.x,b.x),min(a.y,b.y),min(a.z,b.z)};}
static Vec hi(Vec a,Vec b){return {max(a.x,b.x),max(a.y,b.y),max(a.z,b.z)};}
static Vec cross(Vec a,Vec b){return {a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x};}
static float dot(Vec a,Vec b){return a.x*b.x+a.y*b.y+a.z*b.z;}
static Vec unit(Vec a){return a*(1/sqrtf(max(1e-20f,dot(a,a))));}
struct Ray {
    Vec o,d,inv;
    Ray(Vec p, Vec v):o(p),d(v),inv{1.f/v.x,1.f/v.y,1.f/v.z}{}
};
struct Box {
    Vec a{1e6,1e6,1e6},b{-1e6,-1e6,-1e6};
    void add(Vec p){a=lo(a,p);b=hi(b,p);}
    void grow(const Box &v){a=lo(a,v.a);b=hi(b,v.b);}
    float area()const{auto d=b-a;return d.x*d.y+d.y*d.z+d.z*d.x;}
    bool test(const Ray &r,float t)const {
        const float x=(a.x-r.o.x)*r.inv.x, X=(b.x-r.o.x)*r.inv.x;
        const float y=(a.y-r.o.y)*r.inv.y, Y=(b.y-r.o.y)*r.inv.y;
        const float z=(a.z-r.o.z)*r.inv.z, Z=(b.z-r.o.z)*r.inv.z;
        return max(max(min(x,X),min(y,Y)),max(.018f,min(z,Z)))<=
               min(min(max(x,X),max(y,Y)),min(t,max(z,Z)));
    }
};
struct Triangle {
    Vec a,u,v,color;
    Vec center()const{return a+(u+v)*(1.f/3);}
    Box box()const{Box q;q.add(a);q.add(a+u);q.add(a+v);return q;}
    float test(const Ray &r, float best)const {
        Vec p=cross(r.d,v);
        float d=dot(u,p);
        if(fabsf(d)<1e-8f)return best;
        Vec s=r.o-a;
        float x=dot(s,p)/d;
        if(x<0 || x>1)return best;
        Vec q=cross(s,u);
        float y=dot(r.d,q)/d;
        if(y<0 || x+y>1)return best;
        float z=dot(v,q)/d;
        return z>.018f ? min(z,best) : best;
    }
};
struct Node {
    Box box;
    int begin=0,end=0;
    int child=-1,axis=0;
};
static vector<Node> nodes;
static vector<Triangle> mesh;
static void build(int id,int a,int b,int depth=0) {
    Box bounds,centers;
    for(int i=a;i<b;i++){bounds.grow(mesh[i].box());centers.add(mesh[i].center());}
    nodes[id]={bounds,a,b};
    if(b-a<=4 || depth>40)return;
    constexpr int N=12;
    float best=(b-a-.8f)*bounds.area(),pos=0;
    int axis=-1;
    for(int k=0;k<3;k++){
        float w=centers.b[k]-centers.a[k];
        if(w<.001f)continue;
        Box bins[N],p;
        int count[N]={},total=0;
        float cost[N]={};
        for(int i=a;i<b;i++){
            int j=clamp(int((mesh[i].center()[k]-centers.a[k])*N/w),0,N-1);
            count[j]++;bins[j].grow(mesh[i].box());
        }
        for(int j=N-1;j>0;j--){
            p.grow(bins[j]);total+=count[j];
            cost[j]=p.area()*total;
        }
        p=Box();total=0;
        for(int j=0;j<N-1;j++){
            p.grow(bins[j]); total+=count[j];
            float value=p.area()*total+cost[j+1];
            if(value<best && total>0 && total<b-a){
                best=value;axis=k;pos=centers.a[k]+w*(j+1)/N;
            }
        }
    }
    if(axis<0)return;
    int mid=partition(mesh.begin()+a,mesh.begin()+b,[&](const Triangle&t){return t.center()[axis]<pos;})-mesh.begin();
    if(mid==a || mid==b)return;
    int left=nodes.size();
    nodes[id].child=left;nodes[id].axis=axis;
    nodes.resize(left+2);
    build(left,a,mid,depth+1);build(left+1,mid,b,depth+1);
}
template<bool any=false>
int trace(const Ray &ray,float &best) {
    int stack[64]={0},size=1,hit=-1;
    while(size){
        const Node& node=nodes[stack[--size]];
        if(!node.box.test(ray,best))continue;
        if(node.child>=0){
            int dir=ray.d[node.axis]<0;
            stack[size++]=node.child+1-dir;stack[size++]=node.child+dir;
        } else {
            for(int i=node.begin;i<node.end;i++){
                float d=mesh[i].test(ray,best);
                if(d<best){if(any)return i;best=d;hit=i;}
            }
        }
    }
    return hit;
}
int main(){
#ifdef _WIN32
    // The mesh and probe buffers contain arbitrary bytes, including Ctrl-Z and LF.
    if(_setmode(_fileno(stdin),_O_BINARY)==-1 || _setmode(_fileno(stdout),_O_BINARY)==-1)return 4;
#endif
    uint32_t dims[5];
    if(fread(dims,4,5,stdin)!=5)return 1;
    const int nx=dims[0],nz=dims[1],ny=dims[2],samples=dims[3];
    mesh.resize(dims[4]);
    static_assert(sizeof(Triangle)==48);
    if(fread(mesh.data(),sizeof(Triangle),mesh.size(),stdin)!=mesh.size())return 2;
    for(auto &t:mesh){ t.u=t.u-t.a;t.v=t.v-t.a; }
    nodes.resize(1);build(0,0,mesh.size());
    const Vec sun=unit({-1.12f,1.f,.57f});
    vector<array<float,4>> volume(nx*nz*ny);
    #pragma omp parallel for schedule(dynamic,16)
    for(int row=0;row<nz*ny;row++){
        int z=row%nz,y=row/nz;
        for(int x=0;x<nx;x++){
            Vec p{128.f+4*x,1.15f+2.1f*y+.50f*y*y,112.f+4*z};
            float sky=0,nearby=0;
            Vec indirect{0,0,0};
            uint32_t seed=uint32_t(row*nx+x)*2654435761U;
            float phase=(seed>>8)*(6.2831853f/16777216.f);
            for(int k=0;k<samples;k++){
                float dy=(k+.5f)*2/samples-1, r=sqrtf(1-dy*dy);
                float angle=2.3999632f*k+phase;
                Vec dir{cosf(angle)*r,dy,sinf(angle)*r};
                float t=340;
                int hit=trace(Ray(p,dir),t);
                if(hit<0){if(dy>0)sky+=dy*.65f+.675f;continue;}
                if(dy>-.15f)nearby+=max(0.f,1-t*.055f);
                const auto &m=mesh[hit];
                Vec n=unit(cross(m.u,m.v));
                if(dot(dir,n)>0)n=n*(-1);
                float f=dot(sun,n);
                if(f<.01f)continue;
                float shadow=320;
                Vec q=p+dir*t+n*.052f;
                if(trace<true>(Ray(q,sun),shadow)<0){
                    indirect=indirect+m.color*(f*min(1.f,85.f/t));
                }
            }
            float gain=2.f/samples;
            volume[(row*nx+x)]={indirect.x*gain,indirect.y*gain,indirect.z*gain,
                max(0.f,sky*gain-nearby*gain*.12f)};
        }
    }
    return fwrite(volume.data(),16,volume.size(),stdout)==volume.size()?0:3;
}
