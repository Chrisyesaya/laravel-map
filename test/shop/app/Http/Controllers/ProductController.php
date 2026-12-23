<?php
namespace App\Http\Controllers;

use App\Http\Requests\StoreProductRequest;
use App\Http\Resources\ProductResource;
use App\Models\Product;
use Illuminate\Http\Request;

class ProductController extends Controller
{
    public function index(Request $request)
    {
        $query = Product::query()->available()->with(['category:id,name', 'tags']);

        if ($request->filled('search')) {
            $query->where(function ($q) use ($request) {
                $q->where('name', 'like', "%{$request->search}%")
                  ->orWhere('slug', $request->search);
            });
        }

        $query->when($request->max, fn ($q, $max) => $q->where('price', '<=', $max));

        return ProductResource::collection($query->latest()->paginate(20));
    }

    public function show(Product $product)
    {
        return new ProductResource($product->load('category'));
    }

    public function store(StoreProductRequest $request)
    {
        $product = Product::create($request->validated());
        $product->tags()->sync($request->input('tags', []));

        return response()->json($product, 201);
    }

    public function update(Request $request, Product $product)
    {
        $product->update($request->only(['name', 'price']));

        return $product;
    }

    public function destroy(Product $product)
    {
        $product->delete();

        return response()->noContent();
    }
}
