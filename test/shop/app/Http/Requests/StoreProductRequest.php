<?php
namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreProductRequest extends FormRequest
{
    public function rules(): array
    {
        return [
            'category_id' => 'required|exists:categories,id',
            'name' => ['required', 'string'],
            'slug' => ['required', Rule::unique('products', 'slug')],
            'price' => 'required|numeric|min:0',
            'tags' => 'array',
            'tags.*' => 'integer',
        ];
    }
}
